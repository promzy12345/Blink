// Runs before the app paints. Points the page's title, icons and web-app manifest at the chosen
// disguise, so a disguised app never shows "Blink" even for a moment, and installing it puts the
// disguised icon and name on the home screen. Mirrors client/src/lib/disguise.ts.
(function () {
  var apps = {
    calculator: { title: 'Calculator', color: '#202124' },
    weather: { title: 'Weather', color: '#1b63c6' },
    calendar: { title: 'Calendar', color: '#ffffff' },
  };
  var blank = 'ㅤ';
  var d = null;
  try {
    d = JSON.parse(localStorage.getItem('blink.disguise.v1') || 'null');
  } catch (e) {
    d = null;
  }
  var head = document.head;
  function link(rel, href, type) {
    var el = document.createElement('link');
    el.rel = rel;
    if (type) el.type = type;
    el.href = href;
    head.appendChild(el);
  }
  function meta(name, content) {
    var el = document.createElement('meta');
    el.name = name;
    el.content = content;
    head.appendChild(el);
  }
  function themeColor(color) {
    var els = head.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < els.length; i++) els[i].content = color;
  }

  if (d && d.kind === 'invisible' && d.iconId) {
    link('manifest', '/m/' + d.iconId + '.webmanifest');
    link('icon', '/i/' + d.iconId + '-192.png', 'image/png');
    link('apple-touch-icon', '/i/' + d.iconId + '-512.png');
    meta('apple-mobile-web-app-title', blank);
    themeColor('#000000');
    document.title = blank;
  } else if (d && apps[d.kind]) {
    var app = apps[d.kind];
    link('manifest', '/manifests/' + d.kind + '.webmanifest');
    link('icon', '/icons/disguise/' + d.kind + '-192.png', 'image/png');
    link('apple-touch-icon', '/icons/disguise/' + d.kind + '-apple.png');
    meta('apple-mobile-web-app-title', app.title);
    themeColor(app.color);
    document.title = app.title;
  } else {
    link('manifest', '/manifest.webmanifest');
    link('icon', '/icons/icon.svg', 'image/svg+xml');
    link('apple-touch-icon', '/icons/apple-touch-icon.png');
    meta('apple-mobile-web-app-title', 'Blink');
  }
})();
