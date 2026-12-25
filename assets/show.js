// The widget page of show_artifact: draws the call's `html` into a same-origin child frame.
// `document.write`, not `srcdoc`: in a srcdoc frame a click on `<a href="#x">` navigates the content away and
// `history.replaceState` throws. The frame keeps this page, and with it the bridge, alive.
// The HTML comes only from `ccBridge.onToolCall`, which takes messages from cc's own page alone: read from the URL, it
// would let any website run script on cc's origin.
(function () {
  var root = document.documentElement, frame = null, shown = null, themeStyle = null;
  function themeCss() {
    return ':where(:root) { color-scheme: ' + (root.classList.contains('dark') ? 'dark' : 'light') + '; }';
  }
  function draw(call) {
    var html = call.arguments.html;
    if (html === shown) return; // cc may post the same call again; a redraw would lose the page's state
    shown = html;
    if (frame) frame.remove();
    frame = document.createElement('iframe');
    frame.title = call.arguments.title;
    document.body.appendChild(frame);
    var doc = frame.contentDocument;
    doc.open();
    doc.write('<!doctype html><style>' + themeCss() + '</style>');
    themeStyle = doc.querySelector('style');
    doc.write(html);
    doc.close();
  }
  // The bridge keeps `dark` on this page's <html> in step with cc.
  new MutationObserver(function () { if (themeStyle) themeStyle.textContent = themeCss(); })
    .observe(root, { attributes: true, attributeFilter: ['class'] });
  if (window.ccBridge && window.ccBridge.onToolCall) window.ccBridge.onToolCall(draw);
})();
