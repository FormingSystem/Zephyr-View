'use strict';

/** Read Content-Length in bytes. A pipe read may split a UTF-8 sequence or contain several messages. */
function readMessages(stream, receive, onError) {
  let pending = Buffer.alloc(0);
  let length;
  let failed = false;
  stream.once('end', () => {
    if (!failed && (pending.length || length !== undefined)) onError(Error('Incomplete debug protocol message.'));
  });
  stream.on('data', chunk => {
    if (failed) return;
    try {
      pending = Buffer.concat([pending, chunk]);
      while (true) {
        if (length === undefined) {
          const end = pending.indexOf('\r\n\r\n');
          if (end === -1) return;
          const header = pending.toString('ascii', 0, end);
          const lengths = [...header.matchAll(/^Content-Length:[ \t]*(\d+)[ \t]*\r?$/gim)];
          if (lengths.length !== 1) throw new Error('Expected one Content-Length header.');
          length = Number(lengths[0][1]);
          if (!Number.isSafeInteger(length) || length <= 0) throw new Error('Invalid Content-Length.');
          pending = pending.subarray(end + 4);
        }
        if (pending.length < length) return;
        const message = JSON.parse(pending.toString('utf8', 0, length));
        if (!message || typeof message !== 'object' || Array.isArray(message)) throw Error('Expected a debug protocol object.');
        pending = pending.subarray(length);
        length = undefined;
        receive(message);
      }
    } catch (error) {
      failed = true;
      onError(error);
    }
  });
}

function writeMessage(stream, message) {
  const data = Buffer.from(JSON.stringify(message), 'utf8');
  stream.write(Buffer.concat([Buffer.from('Content-Length: ' + data.length + '\r\n\r\n'), data]));
}

module.exports = {readMessages, writeMessage};
