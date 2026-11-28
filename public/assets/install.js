// Installation is always initiated by a user gesture; no automatic native prompt.
export const REMIND_AFTER = 7 * 24 * 60 * 60 * 1000;
export function isInstalled(win, nav) {
  return nav.standalone === true || ['standalone','window-controls-overlay','fullscreen','minimal-ui'].some(mode => win.matchMedia('(display-mode: '+mode+')').matches);
}
export function shouldInvite({installed, hash, dismissedAt, now}) {
  return !installed && !/^#auth\/(reset|verify)(\/|$)/.test(hash) &&
    !(Number.isFinite(dismissedAt) && dismissedAt > 0 && now >= dismissedAt && now - dismissedAt < REMIND_AFTER);
}
export function installGuide(nav) {
  const ua = nav.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(nav.platform || '') && nav.maxTouchPoints > 1)) return {
    text:'No Safari, toque em Compartilhar e depois em Adicionar à Tela de Início. Confirme em Adicionar. Se estiver em outro navegador, abra este site no Safari.'
  };
  if (/Android/i.test(ua)) return {
    text:'Abra este site no Chrome ou em outro navegador compatível. Toque no menu ⋮ e escolha Instalar aplicativo ou Adicionar à tela inicial, se a opção estiver disponível.'
  };
  return {text:'No Chrome ou Edge, procure o ícone de instalação na barra de endereços ou a opção Instalar aplicativo no menu. No Safari do Mac, use Arquivo > Adicionar ao Dock, quando disponível. Se não houver essa opção, continue pelo navegador.'};
}
export function mountInstall(win = window, doc = document, nav = navigator) {
  const invite = doc.querySelector('#install-invite');
  const guide = doc.querySelector('#install-guide');
  const message = doc.querySelector('#install-guide-text');
  const status = doc.querySelector('#install-status');
  const installButton = doc.querySelector('#install-now');
  const key = 'mnemonix_install_dismissed_at';
  let deferred = null, installedThisPage = false, busy = false, dismissedAt = 0, opener;
  try { dismissedAt = Number(win.localStorage.getItem(key)) || 0; } catch {}
  const installed = () => installedThisPage || isInstalled(win, nav);
  function refresh() {
    invite.hidden = !shouldInvite({installed:installed(),hash:win.location.hash,dismissedAt,now:Date.now()});
    installButton.textContent = deferred ? 'Instalar app' : 'Como instalar';
    doc.querySelectorAll('[data-action="install"]').forEach(btn => { btn.hidden = installed(); });
  }
  function dismiss() {
    dismissedAt = Date.now();
    try { win.localStorage.setItem(key,String(dismissedAt)); } catch {}
    refresh();
  }
  function showGuide() {
    message.textContent = installGuide(nav).text;
    opener = doc.activeElement;
    if (!guide.open) guide.showModal();
  }
  async function requestInstall() {
    if (installed() || busy) return;
    if (!deferred) { showGuide(); return; }
    const prompt = deferred;
    deferred = null;
    busy = true;
    installButton.disabled = true;
    try {
      await prompt.prompt();
      const result = await prompt.userChoice;
      if (result.outcome === 'accepted') {
        dismiss();
        status.textContent = 'Instalação solicitada.';
      } else if (result.outcome === 'dismissed') dismiss();
    } catch { showGuide(); }
    finally { busy = false; installButton.disabled = false; refresh(); }
  }
  win.addEventListener('beforeinstallprompt',event => {
    event.preventDefault(); deferred = event; refresh();
  });
  win.addEventListener('appinstalled',() => {
    installedThisPage = true; deferred = null; refresh();
    status.textContent = 'MnemolumeApp instalado.';
    if (guide.open) guide.close();
  });
  for (const mode of ['standalone','window-controls-overlay','fullscreen','minimal-ui']) {
    win.matchMedia('(display-mode: '+mode+')').addEventListener?.('change',refresh);
  }
  win.addEventListener('hashchange',refresh);
  installButton.addEventListener('click',requestInstall);
  doc.querySelector('#install-later').addEventListener('click',() => {
    dismiss(); doc.querySelector('#content')?.focus({preventScroll:true});
  });
  doc.querySelector('#install-guide-close').addEventListener('click',() => guide.close());
  guide.addEventListener('close',() => {
    if (opener?.isConnected && !opener.hidden) opener.focus({preventScroll:true});
  });
  refresh();
  return {requestInstall,refresh};
}
