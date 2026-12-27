// The widget page of show_artifact: draws the call's `html` into a same-origin child frame.
// `document.write`, not `srcdoc`: in a srcdoc frame a click on `<a href="#x">` navigates the content away and
// `history.replaceState` throws. The frame keeps this page, and with it the bridge, alive.
// The HTML comes only from `ccBridge.onToolCall`, which takes messages from cc's own page alone: read from the URL, it
// would let any website run script on cc's origin.
(function () {
  var root = document.documentElement, frame = null, shown = null, themeStyle = null, replies = [], subscribers = [];
  // `ccChat` in the shown page (contract: docs/protocol.md, Chat replies). Permanent: pages in old chats call it.
  var chat = {
    reply: function (text) { return window.ccBridge.sendReply(text); },
    onReplies: function (fn) { subscribers.push(fn); fn(replies); },
  };
  function themeCss() {
    return ':where(:root) { color-scheme: ' + (root.classList.contains('dark') ? 'dark' : 'light') + '; }';
  }
  function draw(call) {
    var html = call.arguments.html;
    replies = call.replies;
    // cc sends the same call again after each reply; a redraw would lose the page's state.
    if (html === shown) return subscribers.forEach(function (fn) { fn(replies); });
    shown = html;
    subscribers = [];
    if (frame) frame.remove();
    frame = document.createElement('iframe');
    frame.title = call.arguments.title;
    document.body.appendChild(frame);
    var doc = frame.contentDocument;
    doc.open();
    window.ccBridge.followHeightOf(frame); // after open(), which drops listeners, and before the page can add its own
    frame.contentWindow.ccChat = chat; // before any write, so the page's first script has it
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
