const variant = document.documentElement.dataset.app;
const button = document.querySelector('button');
const player = document.querySelector('audio');
const status = document.querySelector('[role=status]');

button.onclick = async () => {
  button.disabled = true;
  status.textContent = 'Converting…';
  const worker = new Worker(new URL('./demo-worker.mjs', import.meta.url), {type: 'module'});
  try {
    const params = new URLSearchParams(location.search);
    const core = new URL(params.get('core') || './generated/dist/ffmpeg-core.esm.js', location.href);
    if (core.origin !== location.origin) throw Error('Serve the generated core from this origin.');
    const {wav, message} = await new Promise((resolve, reject) => {
      worker.onerror = e => reject(Error(e.message));
      worker.onmessage = ({data}) => data.error ? reject(Error(data.error)) : resolve(data);
      worker.postMessage({variant, core: core.href});
    });
    if (player.src) URL.revokeObjectURL(player.src);
    player.src = URL.createObjectURL(new Blob([wav], {type: 'audio/wav'}));
    player.hidden = false;
    status.textContent = message;
  } catch (error) {
    status.textContent = 'FAIL: ' + error.message;
  } finally {
    worker.terminate();
    button.disabled = false;
  }
};
