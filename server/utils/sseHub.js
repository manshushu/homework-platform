const teacherSseClients = new Set();

function addTeacherSseClient(req, res) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
  teacherSseClients.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch (e) {
      clearInterval(heartbeat);
      teacherSseClients.delete(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    teacherSseClients.delete(res);
  });
}

function notifyTeacherClients(eventName, payload = {}) {
  if (teacherSseClients.size === 0) return;
  const data = JSON.stringify({ ...payload, ts: Date.now() });
  const chunk = `event: ${eventName}\ndata: ${data}\n\n`;
  for (const res of teacherSseClients) {
    try {
      res.write(chunk);
    } catch (e) {
      teacherSseClients.delete(res);
    }
  }
}

module.exports = {
  addTeacherSseClient,
  notifyTeacherClients
};
