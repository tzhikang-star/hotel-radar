document.getElementById('btnOpen').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD' }, () => {
    window.close();
  });
});

document.getElementById('btnCapture').addEventListener('click', () => {
  const statusEl = document.getElementById('status');
  statusEl.textContent = '正在提取当前页面房源...';
  chrome.runtime.sendMessage({ type: 'CAPTURE_ACTIVE_TAB' }, (res) => {
    if (chrome.runtime.lastError) {
      statusEl.textContent = '提取失败：' + chrome.runtime.lastError.message;
      return;
    }
    statusEl.textContent = (res && res.message) || '操作完成';
  });
});
