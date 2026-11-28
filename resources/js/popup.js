// Minimalist Quick-Save Floating Popup Controller

let captureData = null;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderPopupData() {
  if (!captureData) return;
  const cat = window.LinkCategorizer.CATEGORIES[captureData.categoryId] || window.LinkCategorizer.CATEGORIES.web;
  const icon = window.AppIcons.platforms[cat.id] || window.AppIcons.platforms.web;

  const badge = document.getElementById('popupCatBadge');
  badge.style.background = cat.bg;
  badge.style.color = cat.color;
  badge.innerHTML = `${icon}<span>${esc(cat.label)}${captureData.subType ? ' · ' + esc(captureData.subType) : ''}</span>`;

  document.getElementById('popupDomainText').textContent = captureData.domain || '';
  document.getElementById('popupUrlText').textContent = captureData.url || '';

  const thumbEl = document.getElementById('popupThumb');
  if (captureData.imageUrl) {
    thumbEl.innerHTML = `<img src="${esc(captureData.imageUrl)}" alt="" />`;
  } else {
    thumbEl.innerHTML = `<span style="color:${esc(cat.color)}; width:18px; height:18px; display:grid; place-items:center;">${icon}</span>`;
  }

  const titleEl = document.getElementById('popupTitle');
  if (!titleEl.value && captureData.title && captureData.title !== 'Fetching link preview...') {
    titleEl.value = captureData.title;
  }
}

async function closePopupWindow() {
  try {
    await Neutralino.window.hide();
  } catch {}
  window.close();
}

Neutralino.init();

Neutralino.events.on('ready', async () => {
  document.getElementById('popupCloseIcon').innerHTML = window.AppIcons.winClose;
  document.getElementById('popupOpenIcon').innerHTML = window.AppIcons.external;

  try {
    await Neutralino.window.setDraggableRegion('popupHeader', {
      exclude: ['popupHeaderControls']
    });
  } catch {}

  await window.VaultStorage.init();
  const theme = window.VaultStorage.db.settings.theme || 'dark';
  document.documentElement.setAttribute('data-theme', theme);

  const groupSel = document.getElementById('popupGroup');
  groupSel.innerHTML = `<option value="">Uncategorized</option>` +
    window.VaultStorage.db.groups
      .map(g => `<option value="${esc(g.id)}">${esc(g.name)}</option>`)
      .join('');

  try {
    const raw = await Neutralino.storage.getData('pendingPopupCapture');
    captureData = JSON.parse(raw);
    if (captureData.defaultGroupId) {
      groupSel.value = captureData.defaultGroupId;
    }
    renderPopupData();

    if (!captureData.imageUrl || captureData.title === 'Fetching link preview...') {
      try {
        const fresh = await window.LinkMetadata.fetchLinkMetadata(captureData.url);
        captureData = { ...captureData, ...fresh };
        renderPopupData();
      } catch {}
    }
  } catch {
    document.getElementById('popupDomainText').textContent = 'No link captured';
  }

  document.getElementById('btnPopupClose').addEventListener('click', closePopupWindow);

  document.getElementById('btnPopupOpenMain').addEventListener('click', async () => {
    try {
      await Neutralino.events.broadcast('pinbox:openMain', { url: captureData?.url || '' });
    } catch {}
    await closePopupWindow();
  });

  document.getElementById('popupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!captureData?.url) {
      await closePopupWindow();
      return;
    }

    const saveBtn = document.getElementById('btnPopupSave');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    const linkId = 'lnk_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    let thumbData = {};
    if (captureData.imageUrl) {
      try {
        thumbData = (await window.LinkMetadata.fetchAndSaveLowQualityThumbnail(
          captureData.imageUrl,
          linkId,
          window.VaultStorage.db.settings.thumbPreset
        )) || {};
      } catch (err) {
        console.warn('Popup thumbnail compression skipped:', err);
      }
    }

    await window.VaultStorage.addLink({
      id: linkId,
      url: captureData.url,
      domain: captureData.domain,
      categoryId: captureData.categoryId,
      subType: captureData.subType,
      title: document.getElementById('popupTitle').value.trim() || captureData.domain || captureData.url,
      reason: document.getElementById('popupReason').value.trim(),
      description: captureData.description || '',
      groupId: groupSel.value || null,
      ...thumbData
    });

    // Record saved URL so the main app never re-prompts on focus
    try {
      await Neutralino.storage.setData('lastPopupSavedUrl', captureData.url);
      await Neutralino.events.broadcast('pinbox:linkSaved', { linkId, url: captureData.url });
    } catch {}

    await closePopupWindow();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePopupWindow();
  });

  setTimeout(() => {
    document.getElementById('popupReason').focus();
  }, 60);
});
