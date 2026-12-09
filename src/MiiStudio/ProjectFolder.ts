// A folder on the computer, linked once with the browser's folder picker, that the site can then
// read and write without asking again (Chrome keeps the permission when "Allow on every visit"
// is chosen). Scripts and automation use it to load Miis, voices and scripts, and to save videos.

const DB_NAME = 'MiiStudio_Folder';
const STORE = 'handles';
const KEY = 'project';

interface PermissionHandle extends FileSystemDirectoryHandle {
    queryPermission(desc: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
    requestPermission(desc: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
}

function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
    return new Promise((resolve, reject) => {
        const open = indexedDB.open(DB_NAME, 1);
        open.onupgradeneeded = () => open.result.createObjectStore(STORE);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction(STORE, mode);
            const req = fn(tx.objectStore(STORE));
            tx.oncomplete = () => { resolve(req.result as T); db.close(); };
            tx.onerror = () => { reject(tx.error); db.close(); };
        };
    });
}

function parts(path: string): string[] {
    return path.split(/[\\/]+/).filter((p) => p !== '' && p !== '.');
}

export class ProjectFolder {
    private handle: PermissionHandle | null = null;
    public state: 'none' | 'ask' | 'ready' = 'none';

    public get name(): string | null {
        return this.handle?.name ?? null;
    }

    public static supported(): boolean {
        return 'showDirectoryPicker' in window;
    }

    // Finds the folder linked on an earlier visit.
    public async restore(): Promise<void> {
        try {
            const handle = await idb<PermissionHandle | undefined>('readonly', (s) => s.get(KEY));
            if (handle === undefined)
                return;
            this.handle = handle;
            this.state = (await handle.queryPermission({ mode: 'readwrite' })) === 'granted' ? 'ready' : 'ask';
        } catch (e) {
            this.state = 'none';
        }
    }

    // Must come from a click: opens the folder picker.
    public async link(): Promise<void> {
        const handle = await (window as unknown as { showDirectoryPicker(o: object): Promise<PermissionHandle> }).showDirectoryPicker({ id: 'mii-studio-projet', mode: 'readwrite' });
        await idb('readwrite', (s) => s.put(handle, KEY));
        this.handle = handle;
        this.state = 'ready';
    }

    // Must come from a click: asks again when Chrome forgot the permission.
    public async reauthorize(): Promise<void> {
        if (this.handle === null)
            return this.link();
        this.state = (await this.handle.requestPermission({ mode: 'readwrite' })) === 'granted' ? 'ready' : 'ask';
    }

    private root(): FileSystemDirectoryHandle {
        if (this.handle === null || this.state !== 'ready')
            throw new Error(this.handle === null ? 'Aucun dossier relié : clique sur « 📁 Relier un dossier ».' : 'Le dossier relié doit être réautorisé : clique sur « 📁 Réautoriser ».');
        return this.handle;
    }

    public async dir(path: string, create: boolean = false): Promise<FileSystemDirectoryHandle> {
        let d = this.root();
        for (const p of parts(path))
            d = await d.getDirectoryHandle(p, { create });
        return d;
    }

    public async list(path: string = ''): Promise<{ name: string, kind: 'file' | 'directory' }[]> {
        const d = await this.dir(path);
        const out: { name: string, kind: 'file' | 'directory' }[] = [];
        for await (const [name, h] of (d as unknown as AsyncIterable<[string, FileSystemHandle]>))
            out.push({ name, kind: h.kind });
        return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    }

    public async exists(path: string): Promise<boolean> {
        try { await this.file(path); return true; } catch (e) { return false; }
    }

    public async file(path: string): Promise<File> {
        const p = parts(path);
        const d = await this.dir(p.slice(0, -1).join('/'));
        return (await d.getFileHandle(p[p.length - 1])).getFile();
    }

    public async write(path: string, data: BufferSource | Blob | string): Promise<void> {
        const p = parts(path);
        const d = await this.dir(p.slice(0, -1).join('/'), true);
        const w = await (await d.getFileHandle(p[p.length - 1], { create: true })).createWritable();
        await w.write(data);
        await w.close();
    }
}
