// Compact Quick-Save toast controller (bottom-right, auto-dismiss)

let captureData = null;
let closing = false;
const AUTO_DISMISS_MS = 12000;
let dismissTimer = null;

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

  const domainEl = document.getElementById('popupDomainText');
  domainEl.textContent = captureData.domain || captureData.url || '';
  domainEl.title = captureData.url || '';

  const thumbEl = document.getElementById('popupThumb');
  const fallbackThumb = () => {
    thumbEl.style.background = cat.bg;
    thumbEl.innerHTML = `<span style="color:${esc(cat.color)}; display:grid; place-items:center;">${icon}</span>`;
  };
  if (captureData.imageUrl) {
    thumbEl.style.background = '';
    thumbEl.innerHTML = `<img src="${esc(captureData.imageUrl)}" alt="" />`;
    thumbEl.querySelector('img').addEventListener('error', fallbackThumb, { once: true });
  } else {
    thumbEl.style.background = cat.bg;
    thumbEl.innerHTML = `<span style="color:${esc(cat.color)}; display:grid; place-items:center;">${icon}</span>`;
  }

  const titleEl = document.getElementById('popupTitle');
  if (!titleEl.value && captureData.title && captureData.title !== 'Fetching link preview...') {
    titleEl.value = captureData.title;
  }
}

async function closePopupWindow() {
  if (closing) return;
  closing = true;
  clearTimeout(dismissTimer);
  document.getElementById('popupForm')?.classList.add('leaving');
  await new Promise((r) => setTimeout(r, 150));
  try {
    await Neutralino.window.hide();
  } catch {}
  window.close();
}

// Auto-dismiss like a native toast; paused while hovered / being edited.
function startDismissTimer() {
  const form = document.getElementById('popupForm');
  const bar = document.getElementById('popupTimer');
  const isEngaged = () => form.matches(':hover') || (document.activeElement && document.activeElement !== document.body && form.contains(document.activeElement));

  const arm = () => {
    clearTimeout(dismissTimer);
    bar.classList.remove('run');
    bar.style.transitionDuration = '0ms';
    void bar.offsetWidth;
    bar.style.transitionDuration = AUTO_DISMISS_MS + 'ms';
    bar.classList.add('run');
    dismissTimer = setTimeout(() => {
      if (isEngaged()) return;
      closePopupWindow();
    }, AUTO_DISMISS_MS);
  };
  const pause = () => {
    clearTimeout(dismissTimer);
    bar.classList.remove('run');
    bar.style.transitionDuration = '0ms';
  };

  form.addEventListener('mouseenter', pause);
  form.addEventListener('focusin', pause);
  form.addEventListener('mouseleave', () => {
    if (!isEngaged()) arm();
  });
  arm();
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
      window.LinkMetadata.fetchLinkMetadata(captureData.url)
        .then((fresh) => {
          captureData = { ...captureData, ...fresh };
          renderPopupData();
        })
        .catch(() => {});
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
      reason: '',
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

  // Failsafe: the main window normally positions + shows this (hidden) popup
  // natively. If that did not happen, show it ourselves.
  // Main window positions this hidden popup natively, then flags it; we show
  // ourselves so WebView2 paints (showing from outside leaves it blank).
  (async () => {
    let myTitle = '';
    try { myTitle = await Neutralino.window.getTitle(); } catch {}
    for (let i = 0; i < 30; i++) {
      try {
        if ((await Neutralino.storage.getData('popupPlaced')) === myTitle) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    try { await Neutralino.window.show(); } catch {}
  })();

  startDismissTimer();
});
