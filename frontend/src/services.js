let running;

export function cancelJob() {
  if (!running) return;
  running.finish(new DOMException('Processing canceled.', 'AbortError'));
}

export function runJob(job) {
  cancelJob();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const finish = (error, result) => {
      clearTimeout(timeout);
      worker.terminate();
      running = undefined;
      if (error) reject(error);
      else resolve(result);
    };
    const timeout = setTimeout(() => finish(new Error('Processing exceeded the time limit. Try a smaller document or simpler query.')), 12000);
    running = { finish };
    worker.onmessage = ({ data }) => finish(data.error, data.result);
    worker.onerror = () => finish(new Error('The processing worker could not complete this operation.'));
    worker.postMessage(job);
  });
}

export async function api(path, method = 'GET', body) {
  const response = await fetch('/api/' + path, {
    method,
    cache: 'no-store',
    ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (response.status === 204) return;
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'The server rejected this request.');
  return result;
}

export function download(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const byteSize = text => new TextEncoder().encode(text).length;

export function readableBytes(bytes) {
  if (bytes < 1024) return bytes.toLocaleString() + ' B';
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB';
  return (bytes / 1024 ** 2).toFixed(2) + ' MiB';
}

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(label, action, className) {
  const control = element('button', label, className);
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
}

export function field(label, control) {
  const wrapper = element('label', undefined, 'tool-field');
  control.setAttribute('aria-label', label);
  wrapper.append(element('span', label), control);
  return wrapper;
}

export function select(values, selected) {
  const control = element('select');
  for (const [value, label] of Object.entries(values)) {
    const option = element('option', label);
    option.value = value;
    control.append(option);
  }
  if (selected !== undefined) control.value = selected;
  return control;
}

export function checkbox(checked = false) {
  const control = element('input');
  control.type = 'checkbox';
  control.checked = checked;
  return control;
}
