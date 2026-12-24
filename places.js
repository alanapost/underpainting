// Free and reduced places. Edit OPEN when a place is given or freed (see OPS-RUNBOOK
// "Free and reduced access requests"). Used by the home page and /free-access/.
var OPEN = 5, TOTAL = 5;
document.querySelectorAll('[data-places]').forEach(function (el) {
  el.textContent = OPEN > 0
    ? OPEN + ' of ' + TOTAL + ' places are open right now.'
    : 'All five places are taken right now. Get on the waitlist, and you\u2019ll receive an email when your spot is ready.';
});
