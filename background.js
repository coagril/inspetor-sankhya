// Service worker. A extensão não tem permissão fixa de site: com "activeTab", o Chrome só
// libera a aba atual no momento em que você clica no ícone, usa o atalho ou o menu do
// clique direito. Só então o inspetor.js é injetado naquela aba.
'use strict';

const MENU_ID = 'inspetor-snk';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'Inspecionar campo (Sankhya)',
      contexts: ['all'],
      // Telas nativas ficam em /mge..., telas de addon em /<addon>/Tela.xhtml5.
      // Em outros caminhos, use o ícone ou o atalho.
      documentUrlPatterns: ['*://*/mge*', '*://*/*.xhtml5*']
    });
  });
});

// Ícone e atalho: liga/desliga o modo inspeção em todos os frames da aba.
chrome.action.onClicked.addListener(tab => acionar(tab.id, null, 'alternar'));

chrome.commands.onCommand.addListener((cmd, tab) => {
  if (cmd === 'inspecionar' && tab && tab.id != null) acionar(tab.id, null, 'alternar');
});

// Menu do clique direito: só no frame onde você clicou.
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab || tab.id == null) return;
  acionar(tab.id, [info.frameId || 0], 'menu');
});

async function acionar(tabId, frameIds, modo) {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  try {
    // world MAIN: precisa enxergar o AngularJS da página para ler os metadados.
    await chrome.scripting.executeScript({ target, world: 'MAIN', files: ['inspetor.js'] });
    const res = await chrome.scripting.executeScript({
      target,
      world: 'MAIN',
      func: m => (window.__inspetorSnk ? window.__inspetorSnk.acionar(m) : 'sem-sankhya'),
      args: [modo]
    });
    if (res.length && res.every(r => r.result === 'sem-sankhya')) {
      aviso(tabId, 'Nenhuma tela HTML5 do Sankhya encontrada nesta aba.');
    }
  } catch (e) {
    aviso(tabId, 'Não foi possível inspecionar esta página: ' + (e && e.message ? e.message : e));
  }
}

function aviso(tabId, msg) {
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#c62828' });
  chrome.action.setBadgeText({ tabId, text: '!' });
  chrome.action.setTitle({ tabId, title: msg });
  setTimeout(() => {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    chrome.action.setTitle({ tabId, title: 'Inspecionar campo do Sankhya (Alt+Shift+I)' }).catch(() => {});
  }, 5000);
}
