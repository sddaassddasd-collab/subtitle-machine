const {monitorEventLoopDelay, performance} = require('node:perf_hooks');

function monitorControlLoad(server, io) {
  const delay = monitorEventLoopDelay({resolution: 20});
  let previous, cpu, last, timer, busy = 0;
  function sample() {
    const now = performance.now(), usage = process.cpuUsage(cpu);
    const cpuPercent = Math.round((usage.user + usage.system) / (now - previous) / 10);
    const lag = Math.round(delay.max / 1e6);
    delay.reset();
    previous = now;
    cpu = process.cpuUsage();
    busy = cpuPercent >= 85 ? busy + 1 : 0;
    const warning = lag >= 500 || busy >= 3;
    last = {cpuPercent, lag, memoryMiB: Math.round(process.memoryUsage.rss() / 1048576), warning};
    io.to('operator-load').volatile.emit('control:load', last);
  }
  server.on('listening', () => {
    previous = performance.now();
    cpu = process.cpuUsage();
    delay.enable();
    timer = setInterval(sample, 2000);
    timer.unref();
  });
  server.on('close', () => {clearInterval(timer); delay.disable();});
  return socket => {
    socket.join('operator-load');
    if (last) socket.emit('control:load', last);
  };
}

module.exports = {monitorControlLoad};
