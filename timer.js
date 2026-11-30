// timer worker: chrome throttles timers in background tabs
onmessage = (e) => setTimeout(() => postMessage(e.data.id), e.data.ms);
