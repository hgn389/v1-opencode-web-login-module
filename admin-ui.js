import { i18n } from '/login/i18n-client.js';
import { modelPreferenceKey, readModelPreferences, modelVisible, saveModelVisibility, saveModelVisibilityBatch } from '/web-login/model-visibility.mjs';

(() => {
  'use strict';
  if (window.parent !== window && window.frameElement?.closest('.web-login-dialog')) document.documentElement.dataset.embedded = 'true';
  if (location.pathname === '/web-login/general') {
    const general = document.querySelector('#general-page');
    general.hidden = false;
    i18n.text(document.querySelector('title'), () => 'General settings · OpenCode');
    const panels = [...general.querySelectorAll('details')];
    for (const panel of panels) panel.addEventListener('toggle', () => {
      if (!panel.open) return;
      for (const other of panels) if (other !== panel) other.open = false;
      if (panel.querySelector('iframe')) return;
      const frame = document.createElement('iframe');
      frame.title = panel.querySelector('summary').textContent;
      frame.src = '/web-login/' + panel.dataset.page + '?embedded=1&panel=1';
      frame.addEventListener('load', () => {
        const main = frame.contentDocument?.querySelector('main');
        if (main) new ResizeObserver(() => {
          if (panel.open) frame.style.height = Math.ceil(main.getBoundingClientRect().height) + 'px';
        }).observe(main);
        frame.contentWindow.postMessage({ type: 'web-login-language', locale: i18n.locale }, location.origin);
      });
      panel.append(frame);
    });
    i18n.subscribe(locale => {
      for (const frame of general.querySelectorAll('iframe')) frame.contentWindow.postMessage({ type: 'web-login-language', locale }, location.origin);
    });
    window.addEventListener('message', event => {
      if (window.parent === window || event.origin !== location.origin) return;
      const panel = panels.find(item => item.querySelector('iframe')?.contentWindow === event.source);
      if (!panel) return;
      if (event.data?.type === 'web-login-close' || (panel.dataset.page === 'transfer' && event.data?.type === 'web-login-provider-pending')) window.parent.postMessage(event.data, location.origin);
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && window.parent !== window) window.parent.postMessage({ type: 'web-login-close' }, location.origin);
    });
    return;
  }
  if (new URLSearchParams(location.search).get('panel') === '1') document.documentElement.dataset.panel = 'true';
  const notice = document.querySelector('#notice');
  const sslPage = location.pathname.endsWith('/ssl');
  const passwordPage = location.pathname.endsWith('/password');
  const nativePage = location.pathname.endsWith('/opencode');
   const transferPage = location.pathname.endsWith('/transfer');
   const providersPage = location.pathname.endsWith('/providers') || transferPage;
  const blacklistPage = location.pathname.endsWith('/blacklist');
   document.querySelector(sslPage ? '#ssl-page' : transferPage ? '#transfer-page' : blacklistPage ? '#blacklist-page' : passwordPage ? '#password-page' : nativePage ? '#opencode-page' : providersPage ? '#providers-page' : '#updates-page').hidden = false;
   i18n.text(document.querySelector('title'), () => (sslPage ? 'SSL' : transferPage ? 'Import / Export JSON' : blacklistPage ? 'IP Blacklist' : i18n.t(passwordPage ? 'Đổi mật khẩu' : nativePage ? 'Update & Downgrade' : providersPage ? 'Nhà cung cấp tùy chỉnh' : 'Cập nhật Web Login Module')) + ' · OpenCode');
  document.querySelectorAll('form button, #check-update, #native-check').forEach(button => { button.disabled = true; });
  let csrf, busy = false, available = false, timer, reconnecting = false, watchingJob = false, nativeInfo, nativeLocked;
  let blacklistPageNumber = 1, blacklistTotal = 0, blacklistPageSize = 50, blacklistLoading = false, blacklistRefreshPending = false, blacklistSearchTimer;
  let providerData, providerRevision, providerLocked, providerPendingId, providerJobId, providerError;
  let refreshSequence = 0;
  let providerPendingVisibility, providerVisibilityRetry, modelPreferences, providerSubmitting = false;
  let providerImportPending = false, providerImportBackup;
  const providerImportFile = document.querySelector('#provider-import-file');
  const backupFormat = 'opencode-web-login-providers', maximumBackupBytes = 2 * 1024 * 1024;
  const providerForm = document.querySelector('#provider-form');
  const providerEditor = document.querySelector('#provider-editor');
  const providerList = document.querySelector('#provider-list');
  const visibilityModels = document.querySelector('#provider-visibility-models');
  let visibilityCatalogKey = '';
  const noticeHome = notice.parentNode, noticeAnchor = notice.nextSibling;
  let selectedProviderId = '', editorTrigger;
  const maximumProviderModels = 2000;
  const modelRows = () => [...document.querySelectorAll('.provider-model-row')];
  let toastTimer, autoScanTimer, connectionVersion = 0, scannedVersion = -1, automaticScanning = false;
  const message = text => {
    clearTimeout(toastTimer);
    notice.hidden = !text;
    i18n.text(notice, () => text);
    if (text) toastTimer = setTimeout(() => { notice.hidden = true; i18n.text(notice, ''); }, 2000);
  };
  providerForm.addEventListener('invalid', event => {
    const control = event.target;
    const label = control.closest('label')?.textContent.trim();
    message(`${label ? label + ': ' : ''}${control.validationMessage}`);
  }, true);
  async function call(operation, fields) {
    const response = await fetch(`/web-login/api/${operation}`, {
      method: fields === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'x-opencode-login': '1', 'x-web-login-locale': i18n.locale, ...(fields !== undefined ? { 'content-type': 'application/json', 'x-web-login-csrf': csrf } : {}) },
      ...(fields !== undefined ? { body: JSON.stringify(fields) } : {}), signal: AbortSignal.timeout(25000),
    });
    const data = await response.json();
    if (response.status === 401 && data.loginRequired) {
      message('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
      setTimeout(() => { window.top.location.href = '/login'; }, 1500);
    }
    if (!response.ok) throw Object.assign(new Error(data.message || 'Không xử lý được yêu cầu.'), { status: response.status });
    return data;
  }
  if (sslPage) {
    const form = document.querySelector('#ssl-form');
    const ip = form.elements.ip;
    const output = document.querySelector('#ssl-status');
    const button = form.querySelector('button');
    const link = document.querySelector('#ssl-url');
    function showLink(origin) {
      link.href = origin + '/login';
      link.textContent = link.href;
      link.hidden = false;
    }
    let switching = false;
    async function followHTTPS(target) {
      if (switching || location.origin === target) return;
      switching = true;
      const deadline = Date.now() + 600000;
      while (switching && Date.now() < deadline) {
        try {
          const ready = await fetch(target + '/login/https-ready', {
            credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(3000),
          });
          if (switching && ready.status === 204) { window.top.location.replace(target + '/'); return; }
        } catch { /* The proxy may be restarting. */ }
        await new Promise(resolve => setTimeout(resolve, 2500));
      }
      switching = false;
    }
    async function loadSSL() {
      try {
        const data = await call('ssl-status');
        csrf = data.csrf;
        const selected = ip.value;
        ip.replaceChildren(...(data.ips || []).map(address => new Option(address, address)));
        if (data.ips?.includes(selected)) ip.value = selected;
        button.disabled = !data.ready || !ip.value || data.busy;
        output.textContent = [data.job?.message, data.expiry && 'Chứng chỉ hết hạn ' + new Date(data.expiry).toLocaleString(),
          !data.ready && 'Cần nginx đang chạy và Certbot 5.4 trở lên.', !ip.value && 'Máy chủ chưa có IPv4 công khai.'].filter(Boolean).join(' ');
        const pending = data.job?.ip && ['starting', 'running'].includes(data.job.phase);
        if (pending) showLink(new URL(`https://${data.job.ip}:${data.httpsPort}`).origin);
        else if (data.activeOrigin && data.expiry) showLink(data.activeOrigin);
        else link.hidden = true;
        if (data.job?.phase === 'failed') switching = false;
        if (data.busy) setTimeout(loadSSL, 3500);
      } catch (error) { button.disabled = true; output.textContent = link.hidden ? error.message : 'Đang chờ HTTPS. Trang sẽ tự chuyển khi kết nối sẵn sàng.'; }
    }
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (button.disabled || !form.elements.agree.checked) return;
      button.disabled = true;
      try {
        csrf = (await call('ssl-status')).csrf;
        const result = await call('ssl-issue', { ip: ip.value, agree: true });
        output.textContent = result.message;
        showLink(result.origin);
        followHTTPS(result.origin);
        setTimeout(loadSSL, 2500);
      } catch (error) { output.textContent = error.message; button.disabled = false; }
    });
    loadSSL();
    return;
  }
  function lockBlacklist() {
    document.querySelectorAll('#blacklist-page button').forEach(button => { button.disabled = busy || blacklistLoading; });
    document.querySelectorAll('#blacklist-rows button').forEach(button => { button.disabled ||= !available; });
    document.querySelector('#blacklist-previous').disabled ||= blacklistPageNumber <= 1;
    document.querySelector('#blacklist-next').disabled ||= blacklistPageNumber * blacklistPageSize >= blacklistTotal;
    const boxes = [...document.querySelectorAll('#blacklist-rows input[type=checkbox]')];
    const selected = boxes.filter(input => input.checked).length;
    const all = document.querySelector('#blacklist-select-all');
    all.checked = boxes.length > 0 && selected === boxes.length;
    all.indeterminate = selected > 0 && selected < boxes.length;
    all.disabled = busy || blacklistLoading || !available || !boxes.length;
    boxes.forEach(input => { input.disabled = busy || blacklistLoading || !available; });
    document.querySelector('#blacklist-delete').disabled = busy || blacklistLoading || !available || !selected;
    document.querySelector('#blacklist-selected-count').textContent = `${selected} / ${boxes.length} đã chọn trên trang này`;
  }
  async function refreshBlacklist() {
    if (busy) { blacklistRefreshPending = true; return; }
    if (blacklistLoading) { blacklistRefreshPending = true; return; }
    blacklistLoading = true; lockBlacklist();
    try {
      const query = new URLSearchParams({ page: String(blacklistPageNumber), search: document.querySelector('#blacklist-search').value.trim() });
      const data = await call(`blacklist-status?${query}`);
      if (blacklistRefreshPending || query.get('search') !== document.querySelector('#blacklist-search').value.trim()) { blacklistRefreshPending = true; return; }
      csrf = data.csrf; available = true;
      clearTimeout(timer);
      blacklistPageNumber = data.page; blacklistTotal = data.total; blacklistPageSize = data.pageSize;
      const rows = document.querySelector('#blacklist-rows'); rows.replaceChildren();
      for (const entry of data.entries) {
        const row = document.createElement('tr');
        const selection = document.createElement('td'), checkbox = document.createElement('input');
        checkbox.type = 'checkbox'; checkbox.dataset.ip = entry.ip; checkbox.dataset.updated = String(entry.updated); checkbox.setAttribute('aria-label', `Chọn ${entry.ip}`);
        checkbox.addEventListener('change', lockBlacklist); selection.append(checkbox); row.append(selection);
        for (const value of [entry.ip, entry.country || 'Unknown', String(entry.failures), new Date(entry.updated).toLocaleString()]) {
          const cell = document.createElement('td'); cell.textContent = value; row.append(cell);
        }
        row.children[1].dir = 'ltr';
        const action = document.createElement('td'), button = document.createElement('button');
        button.type = 'button'; button.textContent = 'Unblock'; button.setAttribute('aria-label', `Unblock ${entry.ip}`);
        button.addEventListener('click', async () => {
          if (busy || blacklistLoading || !available || !confirm(`Unblock ${entry.ip} and reset its failed sign-in attempts?`)) return;
          busy = true; lockBlacklist();
          try { await call('blacklist-unblock', { ip: entry.ip, updated: entry.updated }); message(`Unblocked ${entry.ip}.`); }
          catch (error) { message(error.message); }
          finally { busy = false; await refreshWithRetry(); }
        });
        action.append(button); row.append(action); rows.append(row);
      }
      document.querySelector('#blacklist-summary').textContent = data.total ? `${data.total} blocked IP address${data.total === 1 ? '' : 'es'} matching this search.` : 'No blocked IP addresses matching this search.';
      document.querySelector('#blacklist-page-number').textContent = `${data.page} / ${Math.max(1, Math.ceil(data.total / data.pageSize))}`;
    } finally {
      blacklistLoading = false; lockBlacklist();
      if (blacklistRefreshPending) { blacklistRefreshPending = false; queueMicrotask(refreshWithRetry); }
    }
  }
  document.querySelector('#blacklist-refresh').addEventListener('click', refreshWithRetry);
  document.querySelector('#blacklist-select-all').addEventListener('change', event => {
    document.querySelectorAll('#blacklist-rows input[type=checkbox]').forEach(input => { input.checked = event.target.checked; });
    lockBlacklist();
  });
  document.querySelector('#blacklist-delete').addEventListener('click', async () => {
    if (busy || blacklistLoading || !available) return;
    const entries = [...document.querySelectorAll('#blacklist-rows input:checked')].map(input => ({ ip: input.dataset.ip, updated: Number(input.dataset.updated) }));
    if (!entries.length || !confirm(`Xóa lệnh chặn của ${entries.length} IP đã chọn? Các IP này sẽ được phép đăng nhập lại và bộ đếm đăng nhập sai sẽ được đặt lại.`)) return;
    busy = true; lockBlacklist();
    try { const result = await call('blacklist-unblock-batch', { entries }); document.querySelector('#blacklist-operation-error').textContent = ''; message(`Đã xóa lệnh chặn của ${result.removed} IP.`); }
    catch (error) { document.querySelector('#blacklist-operation-error').textContent = `${error.message} Danh sách sẽ được tải lại; vui lòng chọn lại các IP trước khi thử tiếp.`; message(error.message); }
    finally { busy = false; await refreshWithRetry(); }
  });
  for (const [id, direction] of [['blacklist-previous', -1], ['blacklist-next', 1]]) document.getElementById(id).addEventListener('click', () => { blacklistPageNumber += direction; refreshWithRetry(); });
  document.querySelector('#blacklist-search').addEventListener('input', () => {
    clearTimeout(blacklistSearchTimer);
    blacklistSearchTimer = setTimeout(() => { blacklistPageNumber = 1; refreshWithRetry(); }, 300);
  });
  function scheduleRefresh(delay = 3000) {
    clearTimeout(timer);
    timer = setTimeout(refreshWithRetry, delay);
  }
  async function refreshWithRetry() {
    try {
      await refresh();
      if (reconnecting) { reconnecting = false; message('Đã kết nối lại với dịch vụ.'); }
    } catch (error) {
      available = false;
      if (blacklistPage) { document.querySelector('#blacklist-summary').textContent = error.message || 'Unable to load blocked IP addresses.'; lockBlacklist(); }
      document.querySelectorAll('form button, #check-update, #native-check').forEach(button => { button.disabled = true; });
      document.querySelector('#provider-refresh').disabled = true;
      if ([401, 403].includes(error.status)) {
        if (providersPage) {
          watchingJob = providerImportPending = false;
          providerJobId = providerPendingId = providerPendingVisibility = undefined;
          providerError = error.message;
          i18n.text(document.querySelector('#provider-job'), () => providerError);
          lockProvider();
        }
        clearTimeout(timer); message(error.message); return;
      }
      if (providersPage) lockProvider();
      reconnecting = true;
      message('Tạm mất kết nối với dịch vụ. Đang chờ kết nối lại để kiểm tra trạng thái.');
      scheduleRefresh(error.status === 429 ? 60000 : 5000);
    }
  }
  function draw(data) {
    if (data.csrf) csrf = data.csrf;
    available = data.available;
    if (providerJobId && data.job?.id !== providerJobId) {
      watchingJob = false;
      providerJobId = providerPendingId = providerPendingVisibility = undefined;
      providerError = 'Cấu hình đã thay đổi. Vui lòng tải lại danh sách trước khi lưu.';
      if (providerImportPending) i18n.text(document.querySelector('#provider-import-status'), providerError);
      providerImportPending = false;
      message(providerError);
    }
    const running = ['starting', 'running'].includes(data.job?.phase);
    if (['succeeded', 'failed'].includes(data.job?.phase)) {
      if (watchingJob && data.job.message) message(data.job.message);
      watchingJob = false; providerJobId = undefined;
    }
    const locked = running || watchingJob || data.job?.recoveryRequired;
    document.querySelectorAll('form button').forEach(button => { button.disabled = busy || !available || locked; });
    document.querySelectorAll('#check-update, #native-check').forEach(button => { button.disabled = busy || !available; });
    clearTimeout(timer);
    if (running || watchingJob) scheduleRefresh();
    if (!available) {
      message(data.message || 'Chưa bật dịch vụ quản trị. Cài lại module bằng bộ cài Linux để sử dụng.');
       if (providersPage) {
         i18n.text(document.querySelector('#provider-info'), () => data.message || 'Chưa bật dịch vụ quản trị. Cài lại module bằng bộ cài Linux để sử dụng.');
         if (transferPage) document.querySelector('#provider-import-status').textContent = data.message || 'Provider administration is unavailable.';
        lockProvider();
      }
      return;
    }
    if (passwordPage) return;
    if (providersPage) {
      providerData = data.providers || {}; providerLocked = locked;
      if (providerImportPending && ['succeeded', 'failed'].includes(data.job?.phase)) {
        providerImportPending = false;
        document.querySelector('#provider-import-status').textContent = data.job.phase === 'succeeded' ? 'Import completed. OpenCode configuration reloaded.' : 'Import failed. Refresh the list before trying again.';
      }
      renderProviders();
      let savedProvider;
      if (providerPendingId !== undefined && data.job?.phase === 'succeeded') {
        const id = providerPendingId; providerPendingId = undefined;
        savedProvider = id;
        providerVisibilityRetry = providerPendingVisibility; providerPendingVisibility = undefined;
        document.querySelector('#provider-visibility-apply').hidden = false;
        applyProviderVisibility();
        if (providerEditor.open && providerForm.elements.providerId.value.trim() === id) closeProviderEditor();
      }
      if (data.job?.phase === 'failed') { providerPendingId = undefined; providerPendingVisibility = undefined; }
      renderProviderVisibility(savedProvider);
      i18n.text(document.querySelector('#provider-info'), () => (providerData.supported ? providerData.visibilityError || '' : providerData.reason || 'Chưa đọc được cấu hình nhà cung cấp.'));
      i18n.text(document.querySelector('#provider-job'), () => providerError || (data.job?.type === 'providers' && data.job.phase !== 'succeeded' ? data.job.message || '' : ''));
      lockProvider(); return;
    }
    if (nativePage) {
      const info = data.opencode || {};
      nativeInfo = info; nativeLocked = locked;
      i18n.text(document.querySelector('#native-version'), () => (info.version || 'Chưa đọc được'));
      i18n.text(document.querySelector('#native-installed'), () => (info.installedVersion || 'Chưa nhận diện được'));
      i18n.text(document.querySelector('#native-release'), () => (info.release?.version || (info.checked ? info.checkError || 'Chưa có bản ổn định được hỗ trợ' : 'Chưa kiểm tra')));
      i18n.text(document.querySelector('#native-checked'), () => (info.checked ? new Date(info.checked).toLocaleString(i18n.languages.find(language => language.code === i18n.locale)?.tag || 'en') : 'Chưa kiểm tra'));
      i18n.text(document.querySelector('#native-support'), () => (info.reason || (info.pendingRestart ? 'Bản đã cài khác bản đang chạy. Cần khởi động lại để áp dụng.' : info.checked && !info.checkError && !info.canUpdate && !locked ? 'OpenCode đã ở phiên bản mới nhất được hỗ trợ.' : '')));
      const select = document.querySelector('#native-target'), selected = select.value;
      const versions = (info.versions || []).filter(version => /^1\.\d+\.\d+$/.test(version));
      const key = [info.installedVersion, ...versions].join(',');
      if (select.dataset.versions !== key) {
        select.dataset.versions = key;
        select.replaceChildren(i18n.option(() => ('Bản mới nhất của nhánh đang dùng'), ''), ...versions.map(version => i18n.option(() => (`v${version}${version === info.installedVersion ? i18n.t(' (đã cài)') : ''}`), version)));
        if (versions.includes(selected)) select.value = selected;
      }
      i18n.text(document.querySelector('#native-versions-status'), () => (info.versionsError || (info.versionsChecked ? `Có ${versions.length} phiên bản ổn định gần đây; hỗ trợ OpenCode v1 từ 1.18.20.` : 'Bấm kiểm tra để tải danh sách phiên bản.')));
      drawNativeTarget();
      i18n.text(document.querySelector('#native-job'), () => (data.job?.message || ''));
      return;
    }
    i18n.text(document.querySelector('#version'), () => (data.version));
    const release = document.querySelector('#release');
    release.replaceChildren();
    if (data.release) {
      const link = document.createElement('a');
      link.href = data.release.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; i18n.text(link, () => (data.release.version));
      release.append(link);
    } else i18n.text(release, () => (data.checked ? data.checkError || 'Chưa có bản mới phù hợp với kênh đã chọn' : 'Chưa kiểm tra'));
    i18n.text(document.querySelector('#checked'), () => (data.checked ? new Date(data.checked).toLocaleString(i18n.languages.find(language => language.code === i18n.locale)?.tag || 'en') : 'Chưa kiểm tra'));
    const form = document.querySelector('#update-form');
    if (document.activeElement?.closest('form') !== form) {
      form.elements.automatic.checked = data.preferences.automatic;
      form.elements.channel.value = data.preferences.channel;
    }
    form.querySelector('[name=install]').disabled = busy || !data.release || locked;
    i18n.text(document.querySelector('#job'), () => (data.job?.message || ''));
  }
  function drawNativeTarget() {
    if (!nativeInfo) return;
    const select = document.querySelector('#native-target'), target = select.value, info = nativeInfo;
    const compare = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return Math.sign(x[i] - y[i]); return 0; };
    const direction = target && info.installedVersion ? compare(target, info.installedVersion) : 0;
    const crossMajor = target && info.installedVersion && target.split('.')[0] !== info.installedVersion.split('.')[0];
    i18n.text(document.querySelector('#native-target-help'), () => (crossMajor
      ? `Chuyển sang v${target}: hội thoại của mỗi nhánh được giữ trong cơ sở dữ liệu riêng. Bạn cần đăng nhập lại sau khi chuyển.`
      : target ? `${direction < 0 ? 'Hạ cấp' : direction > 0 ? 'Cập nhật' : 'Áp dụng'} từ ${info.installedVersion} sang ${target}. Nếu dữ liệu không tương thích, bộ quản trị sẽ khôi phục bản trước.` : 'Chọn phiên bản thấp hơn để hạ cấp, hoặc cao hơn để cập nhật.'));
    const install = document.querySelector('#native-form [name=install]');
    select.disabled = busy || !available || nativeLocked || !info.supported;
    install.disabled = busy || !available || nativeLocked || (target ? !info.supported || direction === 0 && !info.pendingRestart : !info.canUpdate);
    i18n.text(install, () => (target ? `${i18n.t(direction < 0 ? 'Xác nhận hạ cấp' : direction > 0 ? 'Xác nhận cập nhật' : 'Áp dụng bản đã cài')} v${target}` : info.pendingRestart && (!info.release || info.release.version === info.installedVersion) ? 'Áp dụng bản đã cài' : 'Cập nhật OpenCode'));
  }
  document.querySelector('#native-target').addEventListener('change', () => {
    document.querySelector('#native-form [name=acknowledge]').checked = false;
    drawNativeTarget();
  });
  function providerOperationPending() {
    return providerSubmitting || providerImportPending || watchingJob || providerPendingId !== undefined;
  }
  function lockProvider() {
    const locked = !available || providerLocked || !providerData?.supported || providerImportPending || watchingJob;
    const disabled = busy || locked || providerSubmitting || providerImportPending || watchingJob;
    document.querySelectorAll('#provider-backup input, #provider-backup button').forEach(control => { control.disabled = disabled; });
    document.querySelector('#provider-import').disabled ||= !providerImportBackup;
    document.querySelector('#provider-import-clear').disabled ||= !providerImportFile.value;
    providerForm.querySelectorAll('input, button').forEach(control => { control.disabled = locked || busy && (!automaticScanning || control.tagName === 'BUTTON'); });
    document.querySelector('#provider-new').disabled = disabled;
    providerList.querySelectorAll('button').forEach(button => { button.disabled = disabled || button.dataset.editable !== 'true'; });
    document.querySelector('#provider-refresh').disabled = busy || providerOperationPending();
    document.querySelector('#provider-editor-close').disabled = providerOperationPending();
    providerForm.elements.remove.disabled = disabled || !selectedProviderId;
    document.querySelector('#provider-add-model').disabled = disabled || modelRows().length >= maximumProviderModels;
    providerForm.elements.apiKey.disabled = locked || busy && !automaticScanning || providerForm.elements.clearKey.checked;
     for (const row of modelRows()) row.querySelector('[data-model-visible]').disabled ||= !row.querySelector('[data-model-selected]').checked;
     const selectedRows = modelRows().filter(row => row.querySelector('[data-model-selected]').checked);
     document.querySelector('#provider-delete-models').disabled = disabled || !selectedRows.length;
     const bulk = document.querySelector('#provider-model-visibility-all');
     const shown = selectedRows.filter(row => row.querySelector('[data-model-visible]').checked).length;
     bulk.disabled = disabled || !selectedRows.length;
     bulk.checked = selectedRows.length > 0 && shown === selectedRows.length;
     bulk.indeterminate = shown > 0 && shown < selectedRows.length;
    document.querySelector('#provider-visibility-reload').disabled = disabled || providerPendingId !== undefined;
    const noModels = !visibilityModels.querySelector('input');
    document.querySelectorAll('#provider-visibility-controls input, #provider-visibility-controls .visibility-bulk').forEach(control => { control.disabled = disabled || noModels; });
    if (providersPage && window.parent !== window) window.parent.postMessage({ type: 'web-login-provider-pending', pending: providerOperationPending() }, location.origin);
  }
  function applyProviderVisibility() {
    if (!providerVisibilityRetry) return true;
    try {
      const { id, choices, remove } = providerVisibilityRetry;
      saveModelVisibility(localStorage, id, choices, remove); providerVisibilityRetry = undefined;
      return true;
    } catch { message('Không truy cập được bộ nhớ trình duyệt. Hãy cho phép lưu trữ rồi thử lại.'); return false; }
  }
  document.querySelector('#provider-visibility-reload').addEventListener('click', () => {
    if (!applyProviderVisibility()) return;
    if (window.parent !== window && window.frameElement?.closest('.web-login-dialog')) window.parent.location.reload();
    else location.href = '/';
  });
  function syncVisibilityCheckboxes() {
    const preferences = readModelPreferences(localStorage);
     for (const input of visibilityModels.querySelectorAll('input[data-visibility-model]')) input.checked = modelVisible(preferences, input.dataset.visibilityProvider, input.dataset.visibilityModel);
     syncVisibilityGroups();
   }
   function syncVisibilityGroups() {
     for (const group of visibilityModels.querySelectorAll('[data-visibility-group]')) {
       const inputs = [...group.querySelectorAll('input[data-visibility-model]')];
       const shown = inputs.filter(input => input.checked).length;
       const toggle = group.querySelector('[data-visibility-all]');
       toggle.checked = inputs.length > 0 && shown === inputs.length;
       toggle.indeterminate = shown > 0 && shown < inputs.length;
     }
   }
  function renderProviderVisibility(preferred) {
    const providers = (providerData.visibilityProviders || providerData.providers || []).filter(provider => /^[a-z0-9][a-z0-9_-]{0,62}$/.test(provider.id) && provider.models?.length);
    if (providers.length) document.querySelector('#provider-visibility-apply').hidden = false;
    const key = JSON.stringify(providers.map(({ id, name, models }) => [id, name, models]));
    if (key !== visibilityCatalogKey || preferred) {
      visibilityCatalogKey = key;
      renderVisibilityModels(providers);
    } else {
      try { syncVisibilityCheckboxes(); } catch {}
    }
  }
  function renderVisibilityModels(providers) {
    const expanded = new Map([...visibilityModels.querySelectorAll('details[data-visibility-group]')].map(group => [group.dataset.visibilityGroup, group.open]));
    visibilityModels.replaceChildren();
    document.querySelector('#provider-visibility-empty').hidden = Boolean(providers.length);
    let preferences;
    try { preferences = readModelPreferences(localStorage); }
    catch { message('Không truy cập được bộ nhớ trình duyệt. Hãy cho phép lưu trữ rồi thử lại.'); return; }
    const fragment = document.createDocumentFragment();
    for (const [providerIndex, provider] of providers.entries()) {
      const group = document.createElement('details'); group.className = 'provider-visibility-group'; group.dataset.visibilityGroup = provider.id; group.open = expanded.get(provider.id) ?? false;
      const summary = document.createElement('summary');
      const heading = document.createElement('h3'); heading.id = `visibility-group-${provider.id}`; heading.textContent = provider.name || provider.id;
      group.setAttribute('aria-labelledby', heading.id);
      const providerID = document.createElement('code'); providerID.className = 'provider-visibility-provider-id'; providerID.textContent = provider.id; providerID.dir = 'ltr';
      const count = document.createElement('span'); count.className = 'provider-visibility-count'; count.textContent = String(provider.models.length);
      const sequence = document.createElement('span'); sequence.className = 'provider-sequence'; sequence.textContent = `${providerIndex + 1}.`;
       summary.append(sequence, heading, count, providerID);
       const bulkLabel = document.createElement('label'); bulkLabel.className = 'model-visibility provider-visibility-toggle';
       const bulk = document.createElement('input'); bulk.type = 'checkbox'; bulk.setAttribute('role', 'switch'); bulk.dataset.visibilityAll = '';
       i18n.attr(bulk, 'aria-label', () => `${i18n.t('Hiển thị trong bộ chọn')} · ${provider.name || provider.id} · ${i18n.t('Select All')}`);
       const bulkTrack = document.createElement('span'); bulkTrack.className = 'model-switch-track'; bulkTrack.setAttribute('aria-hidden', 'true');
       bulkLabel.append(bulk, bulkTrack); summary.append(bulkLabel);
       bulkLabel.addEventListener('click', event => event.stopPropagation());
       bulk.addEventListener('change', () => {
         if (saveVisibilityChoices([{ providerID: provider.id, choices: provider.models.map(model => ({ modelID: model.id, visible: bulk.checked })) }])) syncVisibilityCheckboxes();
         else syncVisibilityGroups();
       });
      const models = document.createElement('div'); models.className = 'provider-visibility-group-models';
      group.append(summary, models);
      for (const [modelIndex, model] of provider.models.entries()) {
        const row = document.createElement('label'); row.className = 'provider-visibility-row';
        const text = document.createElement('span'); text.className = 'provider-visibility-name';
        const displayName = model.name || model.id, split = displayName.lastIndexOf('/') + 1;
        const name = document.createElement('strong'); name.textContent = displayName.slice(split);
        text.append(document.createTextNode(displayName.slice(0, split)), name); if (model.id !== displayName) text.title = model.id;
        const input = document.createElement('input'); input.type = 'checkbox'; input.dataset.visibilityProvider = provider.id; input.dataset.visibilityModel = model.id; input.checked = modelVisible(preferences, provider.id, model.id);
        input.setAttribute('role', 'switch');
        const toggle = document.createElement('span'); toggle.className = 'model-visibility';
        const track = document.createElement('span'); track.className = 'model-switch-track'; track.setAttribute('aria-hidden', 'true');
        toggle.append(input, track);
        i18n.attr(input, 'aria-label', () => `${i18n.t('Hiển thị trong bộ chọn')} · ${provider.name || provider.id} · ${model.name || model.id} · ${model.id}`);
         input.addEventListener('change', () => { if (!saveVisibilityChoices([{ providerID: provider.id, choices: [{ modelID: model.id, visible: input.checked }] }])) input.checked = !input.checked; syncVisibilityGroups(); });
        const sequence = document.createElement('span'); sequence.className = 'provider-sequence'; sequence.textContent = `${modelIndex + 1}.`;
        row.append(sequence, text, toggle); models.append(row);
      }
      fragment.append(group);
    }
     visibilityModels.append(fragment); syncVisibilityGroups(); i18n.prune();
  }
  function saveVisibilityChoices(groups) {
    if (busy || providerLocked || !available || !groups.length) return false;
    try {
      if (!applyProviderVisibility()) return false;
      saveModelVisibilityBatch(localStorage, groups);
      document.querySelector('#provider-visibility-apply').hidden = false;
      message('Đã lưu hiển thị model.'); return true;
    } catch { message('Không truy cập được bộ nhớ trình duyệt. Hãy cho phép lưu trữ rồi thử lại.'); return false; }
  }
  for (const [id, visible] of [['#provider-visibility-all', true], ['#provider-visibility-none', false]]) document.querySelector(id).addEventListener('click', () => {
     const groups = [...visibilityModels.querySelectorAll('[data-visibility-group]')].map(group => ({ providerID: group.dataset.visibilityGroup, choices: [...group.querySelectorAll('input[data-visibility-model]')].map(input => ({ modelID: input.dataset.visibilityModel, visible })) }));
    if (saveVisibilityChoices(groups)) syncVisibilityCheckboxes();
  });
  window.addEventListener('storage', event => {
    if (providersPage && (event.key === modelPreferenceKey || event.key === null)) {
      try { syncVisibilityCheckboxes(); } catch {}
    }
  });
  function renderProviders() {
    const fragment = document.createDocumentFragment();
    for (const [providerIndex, provider] of (providerData.providers || []).entries()) {
      const row = document.createElement('li'); row.className = 'provider-list-row'; row.dataset.providerId = provider.id;
      const details = document.createElement('div'); details.className = 'provider-list-details';
      const name = document.createElement('button'); name.type = 'button'; name.className = 'provider-list-name'; name.textContent = provider.name || provider.id;
      const id = document.createElement('code'); id.textContent = provider.id; id.dir = 'ltr';
      const meta = document.createElement('p'); meta.className = 'note';
      i18n.text(meta, () => `${i18n.t('Model')}: ${provider.models?.length || 0}${provider.editable ? '' : i18n.t(' — kiểu cấu hình khác')}`);
      const sequence = document.createElement('span'); sequence.className = 'provider-sequence'; sequence.textContent = `${providerIndex + 1}.`;
      details.append(sequence, name, id, meta);
      const edit = document.createElement('button'); edit.type = 'button'; i18n.text(edit, 'Sửa'); i18n.attr(edit, 'aria-label', () => `${i18n.t('Sửa')} ${provider.name || provider.id}`);
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'provider-list-delete'; i18n.text(remove, 'Xóa nhà cung cấp'); i18n.attr(remove, 'aria-label', () => `${i18n.t('Xóa nhà cung cấp')} · ${provider.name || provider.id}`);
      for (const button of [name, edit]) {
        button.dataset.editable = String(Boolean(provider.editable));
        button.addEventListener('click', () => openProviderEditor(provider.id));
      }
      remove.dataset.editable = String(Boolean(provider.editable));
      remove.addEventListener('click', () => openProviderEditor(provider.id, true));
      const actions = document.createElement('div'); actions.className = 'provider-list-actions'; actions.append(edit, remove);
      row.append(details, actions); fragment.append(row);
    }
    providerList.replaceChildren(fragment);
    document.querySelector('#provider-empty').hidden = !providerData.supported || Boolean(providerData.providers?.length);
    i18n.prune();
  }
  function openProviderEditor(id = '', deleting = false) {
    if (busy || !available || providerLocked || !providerData?.supported) return;
    const provider = providerData.providers?.find(provider => provider.id === id);
    if (id && !provider?.editable) return;
    if (providerVisibilityRetry && !applyProviderVisibility()) return;
    try { modelPreferences = readModelPreferences(localStorage); }
    catch { message('Không truy cập được bộ nhớ trình duyệt. Hãy cho phép lưu trữ rồi thử lại.'); return; }
    editorTrigger = document.activeElement;
    fillProvider(id);
    providerEditor.toggleAttribute('data-delete', deleting);
    providerForm.querySelectorAll('fieldset').forEach(fieldset => { fieldset.hidden = deleting; });
    providerForm.elements.save.hidden = deleting;
    const summary = document.querySelector('#provider-delete-summary'); summary.hidden = !deleting;
    summary.textContent = deleting ? `${provider.name || provider.id} (${provider.id})` : '';
    i18n.text(document.querySelector('#provider-editor-title'), () => deleting ? i18n.t('Xóa nhà cung cấp') : provider ? `${i18n.t('Sửa')} · ${provider.name || provider.id}` : 'Thêm nhà cung cấp mới');
    providerEditor.append(notice);
    providerEditor.showModal();
    document.querySelector('.provider-editor-body').scrollTop = 0;
    (deleting ? document.querySelector('#provider-editor-close') : providerForm.elements[provider ? 'providerName' : 'providerId']).focus({ preventScroll: true });
  }
   function closeProviderEditor() {
     if (!providerEditor.open || providerOperationPending()) return;
    const previousId = selectedProviderId;
    clearTimeout(autoScanTimer); connectionVersion++; scannedVersion = -1;
    providerEditor.close(); noticeHome.insertBefore(notice, noticeAnchor);
    providerForm.reset(); selectedProviderId = ''; providerRevision = undefined;
    document.querySelector('#provider-models').replaceChildren(); i18n.prune();
    if (editorTrigger?.isConnected) editorTrigger.focus();
    else ([...providerList.children].find(row => row.dataset.providerId === previousId)?.querySelector('.provider-list-name') || document.querySelector('#provider-new')).focus();
  }
  document.querySelector('#provider-new').addEventListener('click', () => openProviderEditor());
  document.querySelector('#provider-editor-close').addEventListener('click', closeProviderEditor);
  providerEditor.addEventListener('cancel', event => { event.preventDefault(); closeProviderEditor(); });
  let editorOutside = false;
  const outsideEditor = event => {
    const rect = providerEditor.getBoundingClientRect();
    return event.target === providerEditor && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
  };
  providerEditor.addEventListener('pointerdown', event => { editorOutside = outsideEditor(event); });
  providerEditor.addEventListener('click', event => { if (editorOutside && outsideEditor(event) && !providerSubmitting && providerPendingId === undefined) closeProviderEditor(); editorOutside = false; });
  function modelCount() {
    const rows = modelRows(), count = rows.filter(row => row.querySelector('[data-model-selected]').checked).length;
    i18n.text(document.querySelector('#provider-model-count'), () => (`Đã chọn ${count} / ${rows.length} model.`));
  }
  function modelRow(model = {}, selected = true, container = document.querySelector('#provider-models')) {
    const row = document.createElement('div'); row.className = 'provider-model-row';
    const choice = document.createElement('label'); choice.className = 'check model-choice';
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.dataset.modelSelected = ''; checkbox.checked = selected; i18n.attr(checkbox, 'aria-label', () => (`Chọn model ${model.id || i18n.t('mới')}`));
    const choiceText = document.createElement('span'); i18n.text(choiceText, 'Chọn');
    choice.append(checkbox, choiceText); row.append(choice);
    for (const [field, title] of [['id', 'Model ID'], ['name', 'Tên hiển thị model']]) {
      const label = document.createElement('label');
      const caption = document.createElement('span'); caption.className = 'model-field-caption'; i18n.text(caption, () => title);
      const input = document.createElement('input'); input.type = 'text'; input.maxLength = 128; input.dataset.modelField = field; input.value = model[field] || ''; input.required = field === 'id' && selected; input.autocomplete = 'off'; input.dir = field === 'id' ? 'ltr' : 'auto';
      input.addEventListener('input', () => {
        providerForm.elements.acknowledge.checked = false;
        if (field === 'id') {
          i18n.attr(checkbox, 'aria-label', () => (`Chọn model ${input.value || i18n.t('mới')}`));
          // A renamed model needs a new visibility choice.
           visibility.checked = savedModelVisible(input.value.trim());
           delete row.dataset.visibilityChanged;
           labelVisibility();
           lockProvider();
        }
      });
      label.append(caption, input); row.append(label);
    }
    const visibilityLabel = document.createElement('label'); visibilityLabel.className = 'model-visibility';
    const visibilityCaption = document.createElement('span'); visibilityCaption.className = 'model-field-caption'; i18n.text(visibilityCaption, 'Hiển thị trong bộ chọn');
    const visibility = document.createElement('input'); visibility.type = 'checkbox'; visibility.setAttribute('role', 'switch'); visibility.dataset.modelVisible = ''; visibility.checked = savedModelVisible(model.id);
    const track = document.createElement('span'); track.className = 'model-switch-track'; track.setAttribute('aria-hidden', 'true');
    const labelVisibility = () => {
      i18n.attr(visibility, 'aria-label', () => `${i18n.t('Hiển thị trong bộ chọn')} · ${row.querySelector('[data-model-field=id]').value || i18n.t('mới')}`);
    };
     visibility.addEventListener('change', () => { row.dataset.visibilityChanged = 'true'; providerForm.elements.acknowledge.checked = false; lockProvider(); });
    visibilityLabel.append(visibilityCaption, visibility, track); row.append(visibilityLabel); labelVisibility();
    checkbox.addEventListener('change', () => { row.querySelector('[data-model-field=id]').required = checkbox.checked; providerForm.elements.acknowledge.checked = false; lockProvider(); modelCount(); });
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'model-remove'; remove.textContent = '×'; i18n.attr(remove, 'aria-label', 'Bỏ model'); i18n.attr(remove, 'title', 'Bỏ model');
    remove.addEventListener('click', () => {
      if (modelRows().length > 1) row.remove();
      else { row.querySelectorAll('[data-model-field]').forEach(input => { input.value = ''; }); row.querySelectorAll('[data-model-modality]').forEach(input => { input.checked = true; }); row.dataset.capabilitiesChanged = 'true'; checkbox.checked = true; visibility.checked = false; labelVisibility(); row.querySelector('[data-model-field=id]').required = true; }
      providerForm.elements.acknowledge.checked = false; lockProvider(); modelCount(); i18n.prune();
    });
    row.append(remove); container.append(row);
    const capabilities = document.createElement('fieldset'); capabilities.className = 'model-capabilities';
    const legend = document.createElement('legend'); legend.textContent = 'Input types'; capabilities.append(legend);
    const existingModel = providerData?.providers?.find(provider => provider.id === selectedProviderId)?.models?.some(saved => saved.id === model.id);
    const inputs = model.modalities?.input || (existingModel ? (model.attachment ? ['text', 'image'] : ['text']) : ['text', 'image', 'audio', 'video', 'pdf']);
    row.dataset.capabilitiesChanged = String(!existingModel);
    for (const [type, title] of [['text', 'Text'], ['image', 'Image'], ['audio', 'Audio'], ['video', 'Video'], ['pdf', 'PDF']]) {
      const label = document.createElement('label'); label.className = 'check';
      const input = document.createElement('input'); input.type = 'checkbox'; input.dataset.modelModality = type; input.checked = inputs.includes(type);
      input.addEventListener('change', () => { row.dataset.capabilitiesChanged = 'true'; providerForm.elements.acknowledge.checked = false; lockProvider(); });
      label.append(input, document.createTextNode(title)); capabilities.append(label);
    }
    row.append(capabilities);
  }
  function chooseModels(selected) {
    for (const row of modelRows()) { row.querySelector('[data-model-selected]').checked = selected; row.querySelector('[data-model-field=id]').required = selected; }
    providerForm.elements.acknowledge.checked = false; lockProvider(); modelCount();
  }
  function savedModelVisible(id) {
    // Keep new models hidden even if an old preference matches their ID.
    return Boolean(selectedProviderId && providerData?.providers?.find(provider => provider.id === selectedProviderId)?.models?.some(model => model.id === id) && modelVisible(modelPreferences, selectedProviderId, id));
  }
  function fillProvider(id) {
    clearTimeout(autoScanTimer); connectionVersion++; scannedVersion = -1;
    const provider = providerData?.providers?.find(provider => provider.id === id);
    selectedProviderId = provider?.id || '';
    providerError = ''; i18n.text(document.querySelector('#provider-job'), '');
    providerRevision = providerData?.revision;
    providerForm.reset();
    providerForm.elements.providerId.value = provider?.id || ''; providerForm.elements.providerId.readOnly = Boolean(provider);
    providerForm.elements.providerName.value = provider?.name || ''; providerForm.elements.baseURL.value = provider?.baseURL || '';
    i18n.text(document.querySelector('#provider-key-help'), () => (provider?.hasKey ? 'Khóa đã được cấu hình. Để trống để giữ nguyên; nhập khóa mới để thay thế. Khi đổi Base URL, cần nhập lại hoặc xóa khóa.' : 'Có thể để trống nếu API không yêu cầu khóa. Khóa đã lưu không được trả về trình duyệt.'));
    document.querySelector('#provider-models').replaceChildren();
    const fragment = document.createDocumentFragment();
    for (const model of provider?.models?.length ? provider.models : [{}]) modelRow(model, true, fragment);
    document.querySelector('#provider-models').append(fragment);
    i18n.text(document.querySelector('#provider-scan-status'), () => (''));
    modelCount(); httpConfirmation(); lockProvider(); i18n.prune();
  }
  function httpConfirmation() {
    let insecure = false;
    try { insecure = new URL(providerForm.elements.baseURL.value.trim()).protocol === 'http:'; } catch {}
    document.querySelector('#provider-http').hidden = !insecure; providerForm.elements.allowHttp.required = insecure;
  }
  document.querySelector('#provider-add-model').addEventListener('click', () => { if (modelRows().length < maximumProviderModels) modelRow(); providerForm.elements.acknowledge.checked = false; lockProvider(); modelCount(); });
  providerForm.elements.baseURL.addEventListener('input', () => { providerForm.elements.allowHttp.checked = false; providerForm.elements.allowPrivate.checked = false; providerForm.elements.acknowledge.checked = false; i18n.text(document.querySelector('#provider-scan-status'), () => ('')); httpConfirmation(); });
  providerForm.elements.clearKey.addEventListener('change', () => { if (providerForm.elements.clearKey.checked) providerForm.elements.apiKey.value = ''; lockProvider(); });
  function scheduleAutomaticScan() {
    clearTimeout(autoScanTimer);
    if (!providersPage) return;
    autoScanTimer = setTimeout(() => {
      if (!providerEditor.open || providerEditor.hasAttribute('data-delete') || document.hidden || busy || !available || providerLocked || !providerData?.supported || scannedVersion === connectionVersion) return;
      const { baseURL, apiKey, allowHttp, clearKey, providerId } = providerForm.elements;
      if ([baseURL, apiKey].includes(document.activeElement) || !baseURL.value.trim() || !baseURL.checkValidity() || !apiKey.value.trim() || clearKey.checked || allowHttp.required && !allowHttp.checked || providerId.value && !providerId.checkValidity()) return;
      scanModels({ automatic: true });
    }, 1000);
  }
  for (const name of ['baseURL', 'apiKey', 'providerId']) {
    const control = providerForm.elements[name];
    control.addEventListener('input', () => { connectionVersion++; providerForm.elements.acknowledge.checked = false; scheduleAutomaticScan(); });
    control.addEventListener('change', scheduleAutomaticScan);
    control.addEventListener('blur', scheduleAutomaticScan);
  }
  for (const name of ['allowHttp', 'allowPrivate', 'clearKey']) providerForm.elements[name].addEventListener('change', () => { connectionVersion++; scheduleAutomaticScan(); });
  document.querySelector('#provider-refresh').addEventListener('click', async event => {
    event.target.disabled = true;
    try { await refresh(); message('Đã tải lại danh sách và cấu hình nhà cung cấp.'); }
    catch (error) { message(error.message); }
    finally { lockProvider(); }
  });
  document.querySelector('#provider-select-all').addEventListener('click', () => chooseModels(true));
   document.querySelector('#provider-uncheck-all').addEventListener('click', () => chooseModels(false));
   document.querySelector('#provider-delete-models').addEventListener('click', () => {
     const rows = modelRows().filter(row => row.querySelector('[data-model-selected]').checked);
     if (busy || !available || providerLocked || !rows.length || !confirm(`Delete ${rows.length} selected models from this form? Save the provider to apply the changes.`)) return;
     rows.forEach(row => row.remove());
     if (!modelRows().length) modelRow();
     providerForm.elements.acknowledge.checked = false; lockProvider(); modelCount(); i18n.prune();
   });
   document.querySelector('#provider-model-visibility-all').addEventListener('change', event => {
     for (const row of modelRows().filter(row => row.querySelector('[data-model-selected]').checked)) {
       row.querySelector('[data-model-visible]').checked = event.target.checked;
       row.dataset.visibilityChanged = 'true';
     }
     providerForm.elements.acknowledge.checked = false; lockProvider();
   });
  async function scanModels({ automatic = false } = {}) {
    clearTimeout(autoScanTimer);
    const status = document.querySelector('#provider-scan-status');
    const scanMessage = text => { i18n.text(status, () => text); message(text); };
    if (!providerEditor.open || busy || !available || providerLocked || !providerData?.supported) return;
    if (!providerForm.elements.baseURL.reportValidity()) { scanMessage(providerForm.elements.baseURL.validationMessage); return; }
    if (providerForm.elements.allowHttp.required && !providerForm.elements.allowHttp.checked) { scanMessage('Vui lòng xác nhận dùng HTTP trước khi quét model.'); providerForm.elements.allowHttp.focus(); return; }
    const fields = { revision: providerRevision, provider: {
      id: providerForm.elements.providerId.value.trim(), baseURL: providerForm.elements.baseURL.value.trim(), apiKey: providerForm.elements.apiKey.value.trim(), clearKey: providerForm.elements.clearKey.checked,
      allowHttp: providerForm.elements.allowHttp.checked, allowPrivate: providerForm.elements.allowPrivate.checked,
    } };
    const version = connectionVersion;
    scannedVersion = version;
    busy = true; automaticScanning = automatic; lockProvider(); i18n.text(status, () => ('Đang lấy danh sách model từ nhà cung cấp…'));
    try {
      await refresh();
      const data = await call('provider-models', fields);
      if (version !== connectionVersion) return;
      const rows = modelRows(), existing = new Set(rows.map(row => row.querySelector('[data-model-field=id]').value.trim()));
      const added = data.models.filter(model => !existing.has(model.id));
      const empty = rows.filter(row => ![...row.querySelectorAll('[data-model-field]')].some(input => input.value.trim()));
      if (rows.length - empty.length + added.length > maximumProviderModels) throw new Error(`Danh sách gộp vượt ${maximumProviderModels} model. Hãy bỏ bớt model rồi quét lại.`);
      empty.forEach(row => row.remove());
      const fragment = document.createDocumentFragment();
      for (const model of added) modelRow(model, true, fragment);
      document.querySelector('#provider-models').append(fragment);
      i18n.prune();
      providerForm.elements.acknowledge.checked = false;
      modelCount();
      i18n.text(status, () => (`Quét được ${data.models.length} model, thêm ${added.length} model mới vào biểu mẫu.${data.skipped ? ` Bỏ qua ${data.skipped} mục trùng hoặc không hợp lệ.` : ''} Các lựa chọn và tên model đang có được giữ lại. Chưa lưu cấu hình.`));
      message('Đã quét model. Dùng Select All hoặc Uncheck All, chọn model cần dùng rồi lưu nhà cung cấp.');
    } catch (error) {
      if (version === connectionVersion) {
        scanMessage(error.message);
        if (!automatic) status.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
    finally {
      busy = false; automaticScanning = false; lockProvider();
      if (automatic && version !== connectionVersion) scheduleAutomaticScan();
    }
  }
  document.querySelector('#provider-scan-models').addEventListener('click', scanModels);
  window.addEventListener('pagehide', () => { clearTimeout(toastTimer); clearTimeout(autoScanTimer); clearTimeout(timer); notice.hidden = true; });
  window.addEventListener('beforeunload', event => { if (providersPage && (providerOperationPending())) { event.preventDefault(); event.returnValue = ''; } });
  window.addEventListener('pageshow', event => { if (event.persisted) refreshWithRetry(); });
  providerForm.addEventListener('submit', async event => {
    event.preventDefault(); if (!providerEditor.open || busy || !available || !providerData?.supported || providerLocked) return;
    if (!providerForm.elements.acknowledge.checked) { message('Vui lòng tải lại danh sách và xác nhận đồng ý tải lại cấu hình OpenCode.'); return; }
    const remove = providerEditor.hasAttribute('data-delete') || event.submitter?.name === 'remove', id = providerForm.elements.providerId.value.trim();
    const fields = { acknowledge: true, revision: providerRevision };
    const existingIDs = new Set(providerData?.providers?.find(provider => provider.id === id)?.models?.map(model => model.id) || []);
    const visibility = { id, remove, choices: remove ? [] : modelRows().filter(row => row.querySelector('[data-model-selected]').checked && (row.dataset.visibilityChanged === 'true' || !existingIDs.has(row.querySelector('[data-model-field=id]').value.trim()))).map(row => ({ modelID: row.querySelector('[data-model-field=id]').value.trim(), visible: row.querySelector('[data-model-visible]').checked })) };
    if (remove) fields.id = id;
    else fields.provider = { id, name: providerForm.elements.providerName.value.trim(), baseURL: providerForm.elements.baseURL.value.trim(), apiKey: providerForm.elements.apiKey.value.trim(), clearKey: providerForm.elements.clearKey.checked, allowHttp: providerForm.elements.allowHttp.checked,
      models: modelRows().filter(row => row.querySelector('[data-model-selected]').checked).map(row => {
        const input = [...row.querySelectorAll('[data-model-modality]')].filter(input => input.checked).map(input => input.dataset.modelModality);
        return { ...Object.fromEntries([...row.querySelectorAll('[data-model-field]')].map(input => [input.dataset.modelField, input.value.trim()])), ...(row.dataset.capabilitiesChanged === 'true' ? { attachment: input.some(type => type !== 'text'), modalities: { input } } : {}) };
      }) };
    if (!remove && !fields.provider.models.length) { message('Hãy chọn ít nhất một model trước khi lưu nhà cung cấp.'); return; }
    if (!remove && fields.provider.models.some(model => model.modalities && !model.modalities.input.length)) { message('Select at least one input type for each selected model.'); return; }
    busy = true; providerSubmitting = true; providerError = ''; lockProvider();
    i18n.text(document.querySelector('#provider-job'), 'Đang xử lý một tác vụ quản trị. Vui lòng chờ.');
    try {
      try { readModelPreferences(localStorage); }
      catch { throw new Error('Không truy cập được bộ nhớ trình duyệt. Hãy cho phép lưu trữ rồi thử lại.'); }
      const state = await call('status');
      csrf = state.csrf;
      const data = await call(remove ? 'provider-remove' : 'provider-save', fields);
      providerForm.elements.apiKey.value = ''; providerForm.elements.acknowledge.checked = false;
      watchingJob = true; providerJobId = data.jobId; providerPendingId = id; providerPendingVisibility = visibility; message(data.message);
    } catch (error) { providerError = error.message; i18n.text(document.querySelector('#provider-job'), () => providerError); message(providerError); }
    finally { busy = false; providerSubmitting = false; refreshWithRetry(); }
  });
  function validateProviderBackup(backup, importing = true) {
    const fail = () => { throw new Error('Invalid provider backup: check format, bounded fields, unique IDs and HTTP consent. Existing provider IDs cannot be imported.'); };
    const object = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
    const text = (value, maximum) => typeof value === 'string' && value.length > 0 && value.length <= maximum && value.trim() === value && !/[\x00-\x1f\x7f]|\{(?:env|file):|\$\{/.test(value);
    if (!object(backup, ['format', 'version', 'providers']) || backup.format !== backupFormat || backup.version !== 1 || !Array.isArray(backup.providers) || importing && !backup.providers.length || backup.providers.length > 100) fail();
    const ids = new Set(importing ? (providerData?.providers || []).map(provider => provider.id) : []);
    let models = 0, keys = 0, http = 0;
    for (const provider of backup.providers) {
      if (!object(provider, ['id', 'name', 'baseURL', 'models', 'allowHttp', 'apiKey']) || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(provider.id) || typeof provider.id !== 'string' || ids.has(provider.id) || !text(provider.name, 128) || !text(provider.baseURL, 2048) || typeof provider.allowHttp !== 'boolean') fail();
      ids.add(provider.id);
      let url;
      try { url = new URL(provider.baseURL); } catch { fail(); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || /[{}]/.test(provider.baseURL) || url.protocol === 'http:' && !provider.allowHttp) fail();
      if (url.protocol === 'http:') http++;
      if (provider.apiKey !== undefined) {
        if (!text(provider.apiKey, 4096) || !/^[\x21-\x7e]+$/.test(provider.apiKey)) fail();
        keys++;
      }
      if (!Array.isArray(provider.models) || !provider.models.length || provider.models.length > maximumProviderModels) fail();
      const modelIDs = new Set();
      for (const model of provider.models) {
        if (!object(model, ['id', 'name', 'attachment', 'modalities']) || !text(model.id, 128) || model.name !== undefined && model.name !== '' && !text(model.name, 128) || modelIDs.has(model.id)) fail();
        if (model.attachment !== undefined && typeof model.attachment !== 'boolean') fail();
        if (model.modalities !== undefined) {
          if (!object(model.modalities, ['input', 'output'])) fail();
          for (const [direction, values] of Object.entries(model.modalities)) if (!Array.isArray(values) || direction === 'input' && !values.length || values.length > 5 || new Set(values).size !== values.length || values.some(value => !['text', 'image', 'audio', 'video', 'pdf'].includes(value))) fail();
        }
        modelIDs.add(model.id);
      }
      models += provider.models.length;
      if (models > maximumProviderModels) fail();
    }
    return `${backup.providers.length} providers, ${models} models, ${keys} API keys, ${http} HTTP endpoints`;
  }
  function clearProviderImport() {
    providerImportBackup = undefined; providerImportFile.value = '';
    document.querySelector('#provider-import-preview').textContent = 'Select a backup to preview provider, model and API key counts. Secret values are never displayed.';
    lockProvider();
  }
   document.querySelector('#provider-import-clear').addEventListener('click', clearProviderImport);
   document.querySelector('#provider-import-sample').addEventListener('click', () => {
     const backup = { format: backupFormat, version: 1, providers: [{
       id: 'example-provider', name: 'Example Provider', baseURL: 'https://api.example.com/v1', allowHttp: false,
       models: [{ id: 'example-chat', name: 'Example Chat' }, { id: 'example-reasoning', name: 'Example Reasoning' }, { id: 'example-code', name: 'Example Code' }],
     }] };
     const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
     const link = document.createElement('a'); link.href = url; link.download = 'opencode-providers-example.json';
     try { document.body.append(link); link.click(); }
     finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
   });
  providerImportFile.addEventListener('change', async () => {
    if (busy || !available || providerLocked || watchingJob || providerImportPending) return;
    providerImportBackup = undefined;
    const file = providerImportFile.files[0];
    if (!file) { clearProviderImport(); return; }
    busy = true; lockProvider();
    try {
      if (!/\.json$/i.test(file.name) || !file.size || file.size > maximumBackupBytes) throw new Error('Select a non-empty JSON file no larger than 2 MB.');
      const backup = JSON.parse(await file.text());
      const summary = validateProviderBackup(backup);
      providerImportBackup = backup;
      document.querySelector('#provider-import-preview').textContent = `${summary}. Ready to import as new providers. API key values are not shown.`;
    } catch {
      providerImportFile.value = '';
      document.querySelector('#provider-import-preview').textContent = 'Invalid JSON backup, existing/duplicate IDs, or limits exceeded (2 MB, 100 providers, 2000 models total). No data imported.';
    } finally { busy = false; lockProvider(); }
  });
  document.querySelector('#provider-export').addEventListener('click', async () => {
    if (busy || !available || providerLocked || watchingJob || providerImportPending || !providerData?.supported) return;
    const includeSecrets = document.querySelector('#provider-export-secrets').checked;
    if (includeSecrets && !confirm('Export API keys as plaintext secrets in the JSON file? Anyone with this file can read and use the keys. Store it securely and never share it publicly.')) return;
    busy = true; lockProvider();
    try {
      const { backup } = await call('provider-export', { includeSecrets });
      validateProviderBackup(backup, false);
      if (!includeSecrets && backup.providers.some(provider => Object.hasOwn(provider, 'apiKey'))) throw new Error('Unexpected secrets in export.');
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      if (blob.size > maximumBackupBytes) throw new Error('Export exceeds the 2 MB backup limit.');
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      try {
        link.href = url; link.download = `opencode-providers-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.append(link); link.click();
      } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
      message('Provider JSON download started.');
    } catch { message('Unable to export provider backup. No backup data was displayed.'); }
    finally { document.querySelector('#provider-export-secrets').checked = false; busy = false; lockProvider(); }
  });
  document.querySelector('#provider-import').addEventListener('click', async () => {
    if (busy || !available || providerLocked || watchingJob || providerImportPending || !providerData?.supported || !providerImportBackup) return;
    busy = true; providerSubmitting = true; lockProvider();
    try {
      await refresh();
      if (!available || providerLocked || !providerData?.supported) throw new Error('Providers unavailable.');
      const summary = validateProviderBackup(providerImportBackup);
      if (!confirm(`Import this file: ${summary}?\n\nAPI keys in JSON are plaintext secrets. HTTP endpoints may send keys unencrypted. Existing IDs will not be overwritten.\n\nI have saved my work and acknowledge reloading OpenCode configuration; pending approval requests may be canceled.`)) return;
      // The imported file cannot grant HTTP consent.
      const providers = providerImportBackup.providers.map(provider => ({ ...provider, allowHttp: new URL(provider.baseURL).protocol === 'http:' }));
      const data = await call('provider-import', { revision: providerData.revision, acknowledge: true, providers });
      watchingJob = true; providerJobId = data.jobId; providerImportPending = true;
      document.querySelector('#provider-import-status').textContent = 'Import running. Waiting for the providers job and OpenCode configuration reload.';
      clearProviderImport(); message(data.message || 'Provider import started.');
    } catch {
      clearProviderImport();
      document.querySelector('#provider-import-status').textContent = 'Import was not confirmed. Checking server job status; do not retry until the current operation is resolved.';
    } finally { busy = false; providerSubmitting = false; lockProvider(); refreshWithRetry(); }
  });
  async function refresh() {
    if (blacklistPage) return refreshBlacklist();
    const sequence = ++refreshSequence;
    let data;
    try { data = await call(nativePage ? 'opencode-status' : providersPage ? 'providers-status' : 'status'); }
    catch (error) { if (sequence === refreshSequence) throw error; return; }
    if (sequence === refreshSequence) draw(data);
  }
  for (const [selector, operation] of [['#check-update', 'check'], ['#native-check', 'opencode-check']]) document.querySelector(selector).addEventListener('click', async event => {
    event.target.disabled = true;
    try { draw(await call(operation, {})); }
    catch (error) { message(error.message); }
    finally { event.target.disabled = busy || !available; }
  });
  for (const form of document.querySelectorAll('form')) form.addEventListener('submit', async event => {
    if (form === providerForm) return;
    event.preventDefault();
    if (busy || !available) return;
    const operation = form.id === 'password-form' ? 'password' : form.id === 'native-form' ? form.elements.version.value ? 'opencode-install' : 'opencode-update' : event.submitter?.name === 'install' ? 'update' : 'preferences';
    const fields = {};
    if (operation === 'opencode-install') fields.version = form.elements.version.value;
    if (operation === 'password') {
      if (form.elements.newPassword.value !== form.elements.confirmPassword.value) { message('Hai ô mật khẩu mới chưa khớp.'); return; }
      if (!form.elements.acknowledge.checked) { message('Vui lòng xác nhận đã lưu công việc và đồng ý khởi động lại OpenCode.'); return; }
      fields.newPassword = form.elements.newPassword.value; fields.confirmPassword = form.elements.confirmPassword.value; fields.acknowledge = true;
    }
    if (['update', 'opencode-update', 'opencode-install'].includes(operation)) {
      if (!form.elements.acknowledge.checked) { message('Vui lòng xác nhận đã lưu công việc trước khi cập nhật.'); return; }
      fields.acknowledge = true;
    }
    if (operation === 'preferences') { fields.automatic = form.elements.automatic.checked; fields.channel = form.elements.channel.value; }
    busy = true; form.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      await refresh();
      const data = await call(operation, fields);
      if (['update', 'opencode-update', 'opencode-install'].includes(operation)) watchingJob = true;
      form.querySelectorAll('input[type=password]').forEach(input => { input.value = ''; });
      message(data.message);
      if (operation === 'password') {
        form.hidden = true;
        setTimeout(() => { window.top.location.href = '/login'; }, 6000);
        return;
      }
    } catch (error) { message(error.message); }
    finally { busy = false; if (!form.hidden) refreshWithRetry(); }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && providerEditor.open) { event.preventDefault(); event.stopPropagation(); closeProviderEditor(); return; }
    if (event.key === 'Escape' && window.parent !== window) window.parent.postMessage({ type: 'web-login-close' }, location.origin);
  });
  if (providersPage) lockProvider();
  refreshWithRetry();
})();
