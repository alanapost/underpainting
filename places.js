var OPEN = 5, TOTAL = 5;
document.querySelectorAll('[data-places]').forEach(function (el) {
  el.textContent = OPEN > 0
    ? OPEN + ' of ' + TOTAL + ' places are open right now.'
    : 'All five places are taken right now. Get on the waitlist, and you\u2019ll receive an email when your spot is ready.';
});
