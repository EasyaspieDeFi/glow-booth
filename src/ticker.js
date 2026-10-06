// Timers in a worker keep firing when the window is hidden behind a game.
// The next tick is only sent after the page acknowledges the previous one,
// so a slow PC drops frames instead of piling up a backlog.
let interval = 0, timer = null, next = 0, waiting = false;
function schedule() {
  clearTimeout(timer);
  if (!interval) return;
  const now = performance.now();
  next = Math.max(next + interval, now);
  timer = setTimeout(() => { waiting = true; postMessage(0); }, next - now);
}
onmessage = (e) => {
  if (e.data === 'ack') { waiting = false; schedule(); return; }
  interval = e.data > 0 ? 1000 / e.data : 0;
  next = performance.now();
  if (!waiting) schedule();
};
