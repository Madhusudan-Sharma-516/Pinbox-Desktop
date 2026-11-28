// Local filesystem database & low-quality thumbnail storage for PinBox

const DEFAULT_GROUPS = [
  { id: 'grp_watch', name: 'Watch Later', color: '#EF4444', icon: 'video', createdAt: Date.now() - 4000 },
  { id: 'grp_social', name: 'Social & Reels', color: '#EC4899', icon: 'camera', createdAt: Date.now() - 3000 },
  { id: 'grp_dev', name: 'Dev & Tools', color: '#6366F1', icon: 'code', createdAt: Date.now() - 2000 },
  { id: 'grp_inspo', name: 'Inspiration', color: '#F59E0B', icon: 'sparkles', createdAt: Date.now() - 1000 }
];

const DEFAULT_SETTINGS = {
  autoCapture: true,
  autoOpenModal: false,
  notifyWhenHidden: true,
  unfocusedCaptureMode: 'notify', // 'notify' (click opens popup) | 'popup' (open popup directly)
  popupPosition: 'bottom-right',  // 'bottom-right' | 'bottom-left' | 'bottom-center'
  minimizeToTray: false,
  theme: 'dark',
  thumbPreset: 'low',
  viewMode: 'grid'
};

class VaultStorage {
  constructor() {
    this.dataDir = '';
    this.thumbsDir = '';
    this.dbPath = '';
    this.mountActive = false;
    this.blobCache = new Map();
    this.db = {
      version: 1,
      settings: { ...DEFAULT_SETTINGS },
      groups: [],
      links: []
    };
  }

  async init() {
    let baseDir;
    try {
      const appData = await Neutralino.os.getPath('data');
      baseDir = await Neutralino.filesystem.getJoinedPath(appData, 'PinBox');
    } catch {
      baseDir = await Neutralino.filesystem.getJoinedPath(window.NL_DATAPATH || '.', 'PinBoxData');
    }

    this.dataDir = baseDir;
    this.thumbsDir = await Neutralino.filesystem.getJoinedPath(baseDir, 'thumbs');
    this.dbPath = await Neutralino.filesystem.getJoinedPath(baseDir, 'db.json');

    await this.ensureDir(this.dataDir);
    await this.ensureDir(this.thumbsDir);

    try {
      await Neutralino.server.mount('/thumbs', this.thumbsDir);
      this.mountActive = true;
    } catch (err) {
      console.warn('server.mount /thumbs unavailable, using binary reader fallback:', err);
      this.mountActive = false;
    }

    await this.loadDb();
  }

  async ensureDir(dirPath) {
    try {
      await Neutralino.filesystem.getStats(dirPath);
    } catch {
      await Neutralino.filesystem.createDirectory(dirPath);
    }
  }

  async loadDb() {
    try {
      const raw = await Neutralino.filesystem.readFile(this.dbPath);
      const parsed = JSON.parse(raw);
      this.db = {
        version: 1,
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
        groups: Array.isArray(parsed.groups) ? parsed.groups : [],
        links: Array.isArray(parsed.links) ? parsed.links : []
      };
    } catch {
      // First launch: seed helpful default folder cards
      this.db = {
        version: 1,
        settings: { ...DEFAULT_SETTINGS },
        groups: DEFAULT_GROUPS.map(g => ({ ...g })),
        links: []
      };
      await this.saveDb();
    }
  }

  async saveDb() {
    await Neutralino.filesystem.writeFile(this.dbPath, JSON.stringify(this.db, null, 2));
  }

  getThumbUrl(filename) {
    if (!filename) return null;
    if (this.mountActive) {
      return `/thumbs/${encodeURIComponent(filename)}`;
    }
    return this.blobCache.get(filename) || null;
  }

  async resolveThumbUrl(filename) {
    if (!filename) return null;
    if (this.mountActive) {
      return `/thumbs/${encodeURIComponent(filename)}`;
    }
    if (this.blobCache.has(filename)) {
      return this.blobCache.get(filename);
    }
    try {
      const fullPath = await Neutralino.filesystem.getJoinedPath(this.thumbsDir, filename);
      const buffer = await Neutralino.filesystem.readBinaryFile(fullPath);
      const blob = new Blob([buffer], { type: 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      this.blobCache.set(filename, url);
      return url;
    } catch {
      return null;
    }
  }

  async saveThumbnailFile(filename, arrayBuffer) {
    const fullPath = await Neutralino.filesystem.getJoinedPath(this.thumbsDir, filename);
    await Neutralino.filesystem.writeBinaryFile(fullPath, arrayBuffer);
    if (!this.mountActive) {
      const oldUrl = this.blobCache.get(filename);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      const blob = new Blob([arrayBuffer], { type: 'image/jpeg' });
      this.blobCache.set(filename, URL.createObjectURL(blob));
    }
    return fullPath;
  }

  async deleteThumbnailFile(filename) {
    if (!filename) return;
    if (this.blobCache.has(filename)) {
      URL.revokeObjectURL(this.blobCache.get(filename));
      this.blobCache.delete(filename);
    }
    try {
      const fullPath = await Neutralino.filesystem.getJoinedPath(this.thumbsDir, filename);
      await Neutralino.filesystem.remove(fullPath);
    } catch {
      // Ignore missing thumbnail file
    }
  }

  async getThumbPath(filename) {
    return Neutralino.filesystem.getJoinedPath(this.thumbsDir, filename);
  }

  // Group CRUD
  async addGroup({ name, color, icon }) {
    const group = {
      id: 'grp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      name: name.trim(),
      color: color || '#6366F1',
      icon: icon || 'folder',
      createdAt: Date.now()
    };
    this.db.groups.push(group);
    await this.saveDb();
    return group;
  }

  async updateGroup(id, updates) {
    const idx = this.db.groups.findIndex(g => g.id === id);
    if (idx === -1) return null;
    this.db.groups[idx] = { ...this.db.groups[idx], ...updates };
    await this.saveDb();
    return this.db.groups[idx];
  }

  async deleteGroup(id, deleteLinksInside = false) {
    this.db.groups = this.db.groups.filter(g => g.id !== id);
    if (deleteLinksInside) {
      const toRemove = this.db.links.filter(l => l.groupId === id);
      for (const link of toRemove) {
        await this.deleteThumbnailFile(link.thumbnailFile);
      }
      this.db.links = this.db.links.filter(l => l.groupId !== id);
    } else {
      this.db.links = this.db.links.map(l => (l.groupId === id ? { ...l, groupId: null } : l));
    }
    await this.saveDb();
  }

  // Link CRUD
  async addLink(linkData) {
    const now = Date.now();
    const link = {
      id: linkData.id || ('lnk_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 6)),
      url: linkData.url,
      domain: linkData.domain || '',
      categoryId: linkData.categoryId || 'web',
      subType: linkData.subType || null,
      title: linkData.title || linkData.url,
      description: linkData.description || '',
      reason: linkData.reason || '',
      groupId: linkData.groupId || null,
      favorite: Boolean(linkData.favorite),
      thumbnailFile: linkData.thumbnailFile || null,
      thumbnailWidth: linkData.thumbnailWidth || 0,
      thumbnailHeight: linkData.thumbnailHeight || 0,
      thumbnailBytes: linkData.thumbnailBytes || 0,
      createdAt: now,
      updatedAt: now
    };
    this.db.links.unshift(link);
    await this.saveDb();
    return link;
  }

  async updateLink(id, updates) {
    const idx = this.db.links.findIndex(l => l.id === id);
    if (idx === -1) return null;
    this.db.links[idx] = {
      ...this.db.links[idx],
      ...updates,
      updatedAt: Date.now()
    };
    await this.saveDb();
    return this.db.links[idx];
  }

  async deleteLink(id) {
    const link = this.db.links.find(l => l.id === id);
    if (link && link.thumbnailFile) {
      await this.deleteThumbnailFile(link.thumbnailFile);
    }
    this.db.links = this.db.links.filter(l => l.id !== id);
    await this.saveDb();
  }

  async updateSettings(partial) {
    this.db.settings = { ...this.db.settings, ...partial };
    await this.saveDb();
    return this.db.settings;
  }

  getTotalThumbBytes() {
    return this.db.links.reduce((acc, l) => acc + (l.thumbnailBytes || 0), 0);
  }
}

window.VaultStorage = new VaultStorage();
