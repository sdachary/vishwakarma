/* ── COMPACT MOBILE NAV ────────────────────────────────────────────────────
   Below 640px the section links wrap onto two lines and the bar eats ~122px
   of an 844px screen. On narrow screens they collapse into a native
   <details> menu and the bar keeps only the brand, the theme toggle and the
   order CTA.

   The links are MOVED into the panel, not copied, so the desktop markup stays
   the single source of truth and a nav item can never exist in one place but
   not the other. This script builds that panel at runtime, which means:
   without JS nothing moves and the mobile nav wraps exactly as it did
   before — the compact menu is an enhancement, never a requirement. */
(function () {
  var mq = window.matchMedia('(max-width: 640px)');

  function build(nav) {
    var links = nav.querySelector('.links');
    if (!links) return;

    var menu = nav.querySelector('.lp-nav-menu');
    var panel = menu ? menu.querySelector('.lp-nav-panel') : null;
    if (!menu) {
      menu = document.createElement('details');
      menu.className = 'lp-nav-menu';

      var summary = document.createElement('summary');
      summary.className = 'lp-nav-burger';
      summary.setAttribute('aria-label', 'Menu');
      summary.textContent = '☰';

      panel = document.createElement('nav');
      panel.className = 'lp-nav-panel';
      panel.setAttribute('aria-label', 'Primary');

      menu.appendChild(summary);
      menu.appendChild(panel);
      nav.appendChild(menu);
    }

    // The section links live in one place or the other, so look in both —
    // otherwise a resize (the links are in the panel, not the row) would find
    // nothing and the desktop nav would come back empty.
    var items = links.querySelectorAll('.lp-nav-item');
    if (!items.length) items = panel.querySelectorAll('.lp-nav-item');
    if (!items.length) return;

    if (mq.matches) {
      for (var i = 0; i < items.length; i++) panel.appendChild(items[i]);
      menu.open = false;
      nav.classList.add('lp-nav-compact');
    } else {
      // Restore the section links to the front of the row, in order.
      for (var j = items.length - 1; j >= 0; j--) {
        links.insertBefore(items[j], links.firstChild);
      }
      menu.open = false;
      nav.classList.remove('lp-nav-compact');
    }
  }

  function setup() {
    var navs = document.querySelectorAll('.lp-nav');
    for (var i = 0; i < navs.length; i++) build(navs[i]);
  }

  setup();

  if (mq.addEventListener) mq.addEventListener('change', setup);
  else if (mq.addListener) mq.addListener(setup);

  // An open menu must not outlive the interaction that opened it: a link
  // click (an in-page anchor does not reload the page, so the menu would
  // otherwise sit on top of the section it just scrolled to), a click
  // elsewhere, or Escape.
  document.addEventListener('click', function (e) {
    var menus = document.querySelectorAll('.lp-nav-menu[open]');
    for (var i = 0; i < menus.length; i++) {
      if (menus[i].contains(e.target)) {
        var link = e.target.closest('a');
        if (link) menus[i].open = false;
      } else {
        menus[i].open = false;
      }
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var menus = document.querySelectorAll('.lp-nav-menu[open]');
    for (var i = 0; i < menus.length; i++) {
      menus[i].open = false;
      var burger = menus[i].querySelector('.lp-nav-burger');
      if (burger) burger.focus();
    }
  });
})();
