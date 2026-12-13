(function (root) {
  function create(options) {
    const empty = JSON.stringify({ locations: [], imports: [] });
    let meta = options.readMeta() || null, state = { status: 'loading', message: 'Connecting…' },
      pending = false, running = null, timer, stopped = false;
    const local = () => JSON.stringify(options.getLocal());
    const report = (status, message) => {
      state = { status, message };
      options.onState(state);
    };
    const remember = (account, revision, base) => {
      const next = { account, revision, base };
      options.writeMeta(next);
      meta = next;
    };
    async function perform(choice) {
      report('syncing', 'Syncing…');
      try {
        const remote = await options.getRemote();
        if (stopped) return;
        if (!remote || typeof remote.account !== 'string' || !remote.account ||
            (remote.revision !== null && typeof remote.revision !== 'string'))
          throw Error('Invalid cloud response. Your local cards are unchanged.');
        const incoming = remote.payload === null ? null : JSON.stringify(options.validate(remote.payload));
        if (choice === 'download') {
          if (incoming === null) return report('error', 'There is no cloud collection to download yet.');
          if (!options.canApply()) return report('pending', 'Finish the current entry before downloading.');
          options.applyRemote(options.validate(remote.payload));
          remember(remote.account, remote.revision, incoming);
          return report('synced', 'All changes synced');
        }
        const current = local();
        const sameAccount = meta?.account === remote.account;
        const base = sameAccount ? meta.base : null;
        const localChanged = base === null ? current !== empty : current !== base;
        const remoteChanged = base === null ? incoming !== null : incoming !== base;
        const conflict = incoming !== null && incoming !== current && localChanged && remoteChanged;
        if (!localChanged && incoming !== null && incoming !== current) {
          if (!options.canApply()) return report('pending', 'Cloud changes available. Finish the current entry to sync.');
          options.applyRemote(options.validate(remote.payload));
          remember(remote.account, remote.revision, incoming);
        } else if (conflict && choice !== 'upload') {
          return report('conflict', 'Both devices have changes. Choose which collection to keep in Settings.');
        } else if (choice === 'upload' || (localChanged && current !== incoming)) {
          const snapshot = options.validate(JSON.parse(current));
          const saved = await options.putRemote(snapshot, remote.revision);
          if (stopped) return;
          if (!saved?.revision || typeof saved.revision !== 'string') throw Error('Invalid save response. Retry sync.');
          remember(remote.account, saved.revision, current);
        } else {
          remember(remote.account, remote.revision, incoming ?? current);
        }
        if (local() !== meta.base) {
          pending = true;
          report('pending', 'Changes saved on this device. Sync pending.');
        } else report('synced', 'All changes synced');
      } catch (error) {
        if (stopped) return;
        if (error.status === 409) report('conflict', 'Another device saved while syncing. Your local cards are safe. Open Settings to resolve.');
        else if (error.status === 401) report('auth', 'Sign in again to sync. Cards remain saved on this device.');
        else report('offline', error.message || 'Could not sync. Cards remain saved on this device.');
      }
    }
    function sync(choice) {
      clearTimeout(timer);
      if (running || stopped) return running;
      pending = false;
      running = perform(choice).finally(() => {
        running = null;
        if (pending && !stopped && state.status !== 'conflict') schedule();
      });
      return running;
    }
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => sync(), options.debounce ?? 700);
    }
    return {
      sync,
      changed() {
        if (stopped) return;
        pending = true;
        if (state.status !== 'conflict') {
          report('pending', 'Changes saved on this device. Sync pending.');
          if (!running) schedule();
        }
      },
      getState: () => ({ ...state }),
      stop() { stopped = true; clearTimeout(timer); },
    };
  }
  const api = { create };
  if (typeof module !== 'undefined') module.exports = api;
  else root.CloudSync = api;
})(globalThis);
