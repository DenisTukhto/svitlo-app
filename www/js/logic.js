/* Логика разбора графика отключений (Миколаївобленерго, off.energy.mk.ua).
   Чистые функции без DOM: работают и в приложении, и в Node (для тестов). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SvitloLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var SLOT_MS = 30 * 60 * 1000;      // один слот = 30 минут
  var SLOTS_PER_DAY = 48;
  var RANK = { on: 0, maybe: 1, off: 2 };

  // OFF / SURE_OFF -> света нет; PROBABLY_OFF -> возможно отключение
  function stateOf(type) {
    if (type === 'OFF' || type === 'SURE_OFF') return 'off';
    if (type === 'PROBABLY_OFF') return 'maybe';
    return 'on';
  }

  // "2026-11-09T22:00:00.000000Z" -> ms (обрезаем микросекунды, чтобы парсили все WebView)
  function parseTime(s) {
    return Date.parse(String(s).replace(/(\.\d{3})\d+/, '$1'));
  }

  // Расписания из /api/v2/schedule/active -> массив дней для одной очереди.
  // День: { id, start, end, slots: ['on'|'maybe'|'off' x48] }
  function buildDays(schedules, queueId) {
    var byStart = {};
    (schedules || []).forEach(function (s) {
      var start = parseTime(s.from);
      if (isNaN(start)) return;
      // если на один день пришло два расписания — берём с большим id
      if (!byStart[start] || byStart[start].id < s.id) byStart[start] = s;
    });
    return Object.keys(byStart).map(Number).sort(function (a, b) { return a - b; })
      .map(function (start) {
        var s = byStart[start];
        var slots = [];
        for (var i = 0; i < SLOTS_PER_DAY; i++) slots.push('on');
        (s.series || []).forEach(function (r) {
          if (r.outage_queue_id !== queueId) return;
          var i = r.time_series_id - 1;
          if (i < 0 || i >= SLOTS_PER_DAY) return;
          var st = stateOf(r.type);
          if (RANK[st] > RANK[slots[i]]) slots[i] = st;
        });
        return { id: s.id, start: start, end: start + SLOTS_PER_DAY * SLOT_MS, slots: slots };
      });
  }

  // Склеиваем соседние слоты одного состояния в отрезки.
  function segmentsOfDay(day) {
    var segs = [];
    day.slots.forEach(function (st, i) {
      var a = day.start + i * SLOT_MS, b = a + SLOT_MS;
      var last = segs[segs.length - 1];
      if (last && last.state === st) last.end = b;
      else segs.push({ state: st, start: a, end: b });
    });
    return segs;
  }

  // Сквозная лента по всем дням (отрезки на стыке суток склеиваются).
  function buildTimeline(days) {
    var segs = [];
    days.forEach(function (d) {
      segmentsOfDay(d).forEach(function (sg) {
        var last = segs[segs.length - 1];
        if (last && last.state === sg.state && last.end === sg.start) last.end = sg.end;
        else segs.push({ state: sg.state, start: sg.start, end: sg.end });
      });
    });
    return segs;
  }

  // Что сейчас: состояние, до какого времени, и что дальше.
  function currentInfo(timeline, now) {
    for (var i = 0; i < timeline.length; i++) {
      var s = timeline[i];
      if (now >= s.start && now < s.end) {
        return {
          state: s.state, start: s.start, until: s.end,
          endOfData: i === timeline.length - 1,   // дальше данных нет (график на завтра не опубликован)
          next: timeline[i + 1] || null
        };
      }
    }
    return null;
  }

  // Для главной карточки: «свет есть» = зелёная + жёлтая зоны, «света нет» = только красная.
  // until — когда закончится текущий период (начало красной зоны либо конец красной).
  function lightInfo(timeline, now) {
    var i = -1;
    for (var k = 0; k < timeline.length; k++) {
      if (now >= timeline[k].start && now < timeline[k].end) { i = k; break; }
    }
    if (i < 0) return null;
    var eff = function (s) { return s.state === 'off' ? 'off' : 'on'; };
    var state = eff(timeline[i]), j = i;
    var firstMaybe = timeline[i].state === 'maybe' ? timeline[i] : null;
    while (j + 1 < timeline.length && timeline[j + 1].start === timeline[j].end && eff(timeline[j + 1]) === state) {
      j++;
      if (!firstMaybe && timeline[j].state === 'maybe') firstMaybe = timeline[j];
    }
    var next = (j + 1 < timeline.length && timeline[j + 1].start === timeline[j].end) ? timeline[j + 1] : null;
    return { state: state, until: timeline[j].end, endOfData: next === null, next: next, maybe: firstMaybe };
  }

  // Ближайшее будущее отключение (света нет), которое начинается после now.
  function nextOff(timeline, now) {
    for (var i = 0; i < timeline.length; i++) {
      if (timeline[i].state === 'off' && timeline[i].start > now) return timeline[i];
    }
    return null;
  }

  // Отпечаток графика: { 'началоДня': 'o-m-...' } только для сегодняшнего и будущих дней.
  function fingerprint(days, now) {
    var map = {};
    days.forEach(function (d) {
      if (d.end <= now) return;
      map[d.start] = d.slots.map(function (s) { return s === 'off' ? '2' : s === 'maybe' ? '1' : '0'; }).join('');
    });
    return map;
  }

  // Сравнение прежнего и нового отпечатка -> [{dayStart, kind: 'changed'|'new'}]
  function diffFingerprints(prev, cur) {
    var out = [];
    Object.keys(cur).forEach(function (k) {
      if (!(k in prev)) out.push({ dayStart: +k, kind: 'new' });
      else if (prev[k] !== cur[k]) out.push({ dayStart: +k, kind: 'changed' });
    });
    return out;
  }

  return {
    SLOT_MS: SLOT_MS, stateOf: stateOf, parseTime: parseTime,
    buildDays: buildDays, segmentsOfDay: segmentsOfDay, buildTimeline: buildTimeline,
    currentInfo: currentInfo, lightInfo: lightInfo, nextOff: nextOff,
    fingerprint: fingerprint, diffFingerprints: diffFingerprints
  };
});
