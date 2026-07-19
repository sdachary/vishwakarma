(function() {
  if (window._sentryInit) return; window._sentryInit = true;
  var s = document.createElement('script');
  s.src = 'https://browser.sentry-cdn.com/8.52.0/bundle.min.js';
  s.crossOrigin = 'anonymous';
  s.onload = function() {
    Sentry.init({
      dsn: 'https://f4a0bef8b2ade81962b23622ad3b01bc@o4511755199774720.ingest.us.sentry.io/4511755228807168',
      environment: 'production',
      tracesSampleRate: 0.2,
    });
  };
  document.head.appendChild(s);
})();
