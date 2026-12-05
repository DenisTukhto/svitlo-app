// Чинит cordova-plugin-background-mode под Android 12+ (PendingIntent требует FLAG_IMMUTABLE).
// Запускается автоматически при каждой сборке (after_prepare), повторный запуск безопасен.
const fs = require('fs'), path = require('path');
module.exports = function (ctx) {
  const root = ctx.opts.projectRoot;
  [
    path.join(root, 'platforms/android/app/src/main/java/de/appplant/cordova/plugin/background/ForegroundService.java'),
    path.join(root, 'plugins/cordova-plugin-background-mode/src/android/ForegroundService.java')
  ].forEach(function (file) {
    if (!fs.existsSync(file)) return;
    const src = fs.readFileSync(file, 'utf8');
    if (src.includes('FLAG_IMMUTABLE')) return;
    const out = src.replace('PendingIntent.FLAG_UPDATE_CURRENT);', 'PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);');
    if (out !== src) { fs.writeFileSync(file, out); console.log('[svitlo] patched ' + file); }
  });
};
