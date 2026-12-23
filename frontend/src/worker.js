import { processJob } from './json/index.js';

self.onmessage = ({ data }) => {
  try {
    self.postMessage({ result: processJob(data) });
  } catch (error) {
    self.postMessage({ error: {
      message: error.message,
      offset: error.offset,
      end: error.end,
      line: error.line,
      column: error.column,
    } });
  }
};
