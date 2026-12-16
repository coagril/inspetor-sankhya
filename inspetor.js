// Inspetor de Campos (Sankhya)
// Injetado na página só quando você aciona a extensão (ícone, atalho ou clique direito).
// Só lê os metadados que a própria tela já carregou:
//   - nenhuma requisição de rede (não há fetch, XMLHttpRequest nem serviço do Sankhya aqui);
//   - nada é gravado nem guardado;
//   - todo texto vai para a tela por textContent (nunca innerHTML).
(() => {
  'use strict';
  if (window.__inspetorSnk) return;

  const NOME_OK = /^[A-Za-z0-9_.]+$/;
  const COLUNAS_IGNORADAS = /^(checkbox|cbx|0)$/i;
  const TIPOS = {
    I: 'Inteiro', F: 'Decimal', S: 'Texto', D: 'Data', H: 'Data e hora',
    T: 'Hora', C: 'Texto longo (CLOB)', B: 'Binário (BLOB)'
  };

  let ultimoMenu = null; // { path, x, y, quando } do último clique direito
  let mira = null;       // modo inspeção ligado
  let painel = null;     // painel aberto

  // Depois da primeira vez, o clique direito já aponta o campo direto.
  window.addEventListener('contextmenu', e => {
    ultimoMenu = { path: soElementos(e.composedPath()), x: e.clientX, y: e.clientY, quando: Date.now() };
  }, true);

  // ---------- leitura dos metadados da tela ----------
  function seguro(fn, padrao = null) {
    try { const v = fn(); return v === undefined ? padrao : v; } catch (_) { return padrao; }
  }
  const soElementos = path => path.filter(n => n && n.nodeType === 1);

  function caminhoDe(el) {
    const p = [];
    for (let n = el; n; n = n.parentElement || seguro(() => n.getRootNode().host)) p.push(n);
    return p;
  }

  function angularDaPagina() {
    const a = window.angular;
    return a && typeof a.element === 'function' ? a : null;
  }

  function escopos(el) {
    const a = angularDaPagina();
    if (!a || !el) return [];
    return seguro(() => {
      const j = a.element(el), out = [];
      const iso = j.isolateScope && j.isolateScope();
      if (iso) out.push(iso);
      const s = j.scope && j.scope();
      if (s && s !== iso) out.push(s);
      return out;
    }, []);
  }

  const ehDataset = o => !!o && typeof o === 'object' && typeof o.getEntityName === 'function';

  function datasetDoEscopo(s) {
    if (!s) return null;
    for (const k of ['skDataset', 'dataset', 'ds', 'skDs']) {
      const v = seguro(() => s[k]);
      if (ehDataset(v)) return v;
    }
    return null;
  }

  function datasetEm(elementos, limite = 60) {
    for (let i = 0; i < elementos.length && i < limite; i++) {
      for (const s of escopos(elementos[i])) {
        const ds = datasetDoEscopo(s);
        if (ds) return ds;
      }
    }
    return null;
  }

  // Sobe pelo caminho do clique até achar algo que identifique um campo.
  function acharCampo(path) {
    for (let i = 0; i < path.length && i < 40; i++) {
      const el = path[i];
      if (!el.tagName || !el.getAttribute) continue;

      // Formulário HTML5: o nome do campo está no escopo do <sk-form-item>.
      if (el.tagName.toLowerCase() === 'sk-form-item') {
        for (const s of escopos(el)) {
          const p = seguro(() => s.properties);
          if (p && typeof p.fieldName === 'string' && p.fieldName) {
            return { campo: p.fieldName, rotulo: p.description || null, ds: datasetDoEscopo(s), el, origem: 'formulário' };
          }
        }
      }

      // Grade (ag-grid): col-id da célula ou do cabeçalho é o nome do campo.
      const col = el.getAttribute('col-id');
      if (col && NOME_OK.test(col) && !COLUNAS_IGNORADAS.test(col)) {
        return { campo: col, rotulo: null, ds: null, el, origem: 'grade' };
      }

      // Outras telas sk-* e componentes.
      for (const nome of ['sk-field-name', 'field-name', 'data-field-name', 'fieldname', 'data-field']) {
        const v = el.getAttribute(nome);
        if (v && NOME_OK.test(v)) return { campo: v, rotulo: null, ds: null, el, origem: 'atributo ' + nome };
      }
    }
    return null;
  }

  // Lista de opções do metadata. O Sankhya usa formatos diferentes conforme o campo:
  // [{value,label}], ["N=Não"], ["N","Não"], ["Não","Sim"] (só rótulo) ou { N: 'Não' }.
  // Quando os nomes das chaves não são conhecidos, separa pelo conteúdo: código é curto e
  // em maiúsculas/dígitos (N, S, 1, AB); rótulo é texto (Não, Sim, Jurídica).
  const CHAVES_VALOR = ['value', 'valor', 'key', 'code', 'codigo', 'cod', 'id', 'val', 'data'];
  const CHAVES_ROTULO = ['label', 'opcao', 'description', 'descricao', 'desc', 'text', 'texto', 'name', 'nome', 'display', 'caption', 'title'];
  const ehCodigo = s => /^[A-Z0-9_]{1,3}$/.test(s) || /^-?\d+$/.test(s);

  function umaOpcao(o) {
    if (o == null) return null;
    if (typeof o !== 'object') {
      const s = String(o).trim();
      const m = s.match(/^([^=]{1,20}?)\s*=\s*(.+)$/) || s.match(/^(\S{1,5})\s+-\s+(.+)$/);
      if (m) return { valor: m[1].trim(), opcao: m[2].trim() };
      return ehCodigo(s) ? { valor: s, opcao: '' } : { valor: '', opcao: s };
    }
    // Todos os campos simples do objeto (ou do par ["N", "Não"]).
    const pares = Array.isArray(o)
      ? o.map((v, i) => [String(i), v])
      : Object.keys(o).map(k => [k, seguro(() => o[k])]);
    const simples = pares.filter(([, v]) => v != null && typeof v !== 'object' && typeof v !== 'function' && String(v).trim() !== '')
      .map(([k, v]) => [k, String(v).trim()]);
    const porChave = chaves => { for (const k of chaves) { const p = simples.find(([c]) => c === k); if (p) return p[1]; } return null; };

    let v = Array.isArray(o) ? null : porChave(CHAVES_VALOR);
    let t = Array.isArray(o) ? null : porChave(CHAVES_ROTULO);
    if (v != null && t == null && !ehCodigo(v)) { t = v; v = null; }   // "value" com texto: é rótulo
    if (v == null) { const c = simples.find(([, x]) => ehCodigo(x) && x !== t); if (c) v = c[1]; }
    if (t == null) { const c = simples.find(([, x]) => !ehCodigo(x) && x !== v); if (c) t = c[1]; }
    return { valor: v != null ? v : '', opcao: t != null ? t : '' };
  }

  function opcoes(lista) {
    let itens;
    if (Array.isArray(lista)) itens = lista.map(umaOpcao);
    else if (lista && typeof lista === 'object') itens = Object.keys(lista).map(k => ({ valor: k, opcao: String(lista[k]) }));
    else return [];
    itens = itens.filter(o => o && (o.valor !== '' || o.opcao !== ''));

    // Caixa de marcação: no Sankhya é gravada como S/N. Completa o que faltar.
    const codigoDe = { sim: 'S', nao: 'N' }, rotuloDe = { S: 'Sim', N: 'Não' };
    if (itens.length && itens.every(o => o.valor === '' && codigoDe[normalizar(o.opcao)])) {
      itens.forEach(o => { o.valor = codigoDe[normalizar(o.opcao)]; o.deduzido = true; });
    } else if (itens.length && itens.every(o => o.opcao === '' && rotuloDe[o.valor])) {
      itens.forEach(o => { o.opcao = rotuloDe[o.valor]; o.deduzido = true; });
    }
    return itens.sort((a, b) => (a.valor || a.opcao).localeCompare(b.valor || b.opcao, 'pt-BR', { numeric: true }));
  }

  function resolver(path) {
    const achado = acharCampo(path);
    let ds = achado && achado.ds;
    if (!ds && achado) {
      const grade = achado.el.closest && achado.el.closest('sk-datagrid, [sk-datagrid]');
      if (grade) ds = datasetEm([grade], 1);
    }
    if (!ds) ds = datasetEm(path);

    const r = {
      campo: achado ? achado.campo : null,
      origem: achado ? achado.origem : null,
      el: achado ? achado.el : null,
      instancia: seguro(() => ds.getEntityName()),
      descricaoInstancia: seguro(() => ds.getEntityDescription()),
      resourceID: seguro(() => new URL(location.href).searchParams.get('resourceID')),
      tabela: null, coluna: null, rotulo: achado ? achado.rotulo : null, tipo: null,
      referencia: null, ligacao: null, campoLigacao: null, tabelaLigacao: null,
      calculado: false, adicional: false, opcoes: [], valor: null, temMetadados: false
    };
    if (!achado) return r;

    const campo = achado.campo;
    r.coluna = campo.split('.').pop();
    if (campo.includes('.')) r.ligacao = campo.split('.')[0];

    const md = ds && typeof ds.getFieldMetadata === 'function' ? seguro(() => ds.getFieldMetadata(campo)) : null;
    if (!md) return r;

    r.temMetadados = true;
    r.tabela = md.tableName || null;
    r.coluna = md.id || r.coluna;
    r.rotulo = md.description || r.rotulo;
    r.tipo = (md.userType && md.userType !== 'ENTITY' ? md.userType : md.dataType) || null;
    if (md.fk && md.fk.entity) {
      const t = md.fk.fmdPresentation && md.fk.fmdPresentation.tableName;
      r.referencia = (t ? t + '.' : '') + (md.fk.targetField || '?') + ' (' + md.fk.entity + ')';
    }
    r.calculado = !!md.calculated;
    r.adicional = !!md.isUserField || /^AD_/i.test(r.coluna);
    if (r.ligacao) {
      r.campoLigacao = md.codeFieldName || null;
      const mdCod = r.campoLigacao ? seguro(() => ds.getFieldMetadata(r.campoLigacao)) : null;
      r.tabelaLigacao = (mdCod && mdCod.tableName) || null;
      if (md.relationEntityName && md.relationEntityName !== r.ligacao) r.ligacao += ' (' + md.relationEntityName + ')';
    }
    r.opcoes = opcoes(md.options);
    r.metadados = md;
    r.valor = valorDoBanco(achado, r, ds);
    return r;
  }

  // ---------- valor gravado no banco (campos de lista e caixas de marcação) ----------
  const normalizar = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

  // Textos que a tela mostra no campo: valor de input/select e textos das folhas do elemento.
  function textosExibidos(el) {
    const out = [];
    const add = t => { if (t != null && String(t).trim() && String(t).length <= 80) out.push(String(t)); };
    const campos = el.matches && el.matches('input, select, textarea') ? [el] : Array.from(el.querySelectorAll('input, select, textarea'));
    for (const c of campos) {
      if (c.tagName === 'SELECT') { const o = c.options[c.selectedIndex]; if (o) { add(o.text); add(o.value); } }
      else if (c.type !== 'checkbox' && c.type !== 'radio' && c.type !== 'hidden') add(c.value);
    }
    const folhas = el.children.length ? el.querySelectorAll('*') : [el];
    for (const f of folhas) {
      if (f.children.length === 0 && !f.matches('label, input, select, textarea, script, style')) add(f.textContent);
    }
    return out;
  }

  // Encontra a opção que corresponde ao que está na tela. Devolve { valor, opcao, fonte } ou null.
  function valorDoBanco(achado, r, ds) {
    const el = achado.el;
    const caixa = el.matches && el.matches('input[type=checkbox]') ? el : el.querySelector && el.querySelector('input[type=checkbox]');
    if (!r.opcoes.length && !caixa) return null; // só campos de lista ou caixa de marcação

    const porOpcao = (valor, fonte) => {
      const o = r.opcoes.find(x => x.valor === String(valor));
      return o ? { valor: o.valor, opcao: o.opcao, fonte } : null;
    };

    if (caixa) {
      const v = caixa.checked ? 'S' : 'N';
      return porOpcao(v, 'caixa de marcação') || { valor: v, opcao: caixa.checked ? 'Sim' : 'Não', fonte: 'caixa de marcação' };
    }

    for (const texto of textosExibidos(el)) {
      const t = normalizar(texto);
      const partes = [t].concat(t.split(/\s+-\s+/)); // aceita "N - Não"
      for (const o of r.opcoes) {
        if (partes.includes(normalizar(o.opcao)) && o.opcao) return { valor: o.valor, opcao: o.opcao, fonte: 'texto da tela' };
      }
      for (const o of r.opcoes) {
        if (t === normalizar(o.valor)) return { valor: o.valor, opcao: o.opcao, fonte: 'texto da tela' };
      }
    }

    // Formulário: o registro atual do dataset é o mesmo do formulário. Na grade não vale (seria a linha selecionada).
    if (achado.origem === 'formulário' && ds && typeof ds.getFieldValue === 'function') {
      const v = seguro(() => ds.getFieldValue(achado.campo));
      if (v != null && v !== '') return porOpcao(v, 'registro atual') || null;
    }
    return null;
  }

  // Metadados do campo em JSON, sem funções e sem ciclos (para conferir o formato das opções).
  function resumoMetadados(md) {
    const limpar = (v, nivel) => {
      if (v == null || typeof v !== 'object') return typeof v === 'function' ? undefined : v;
      if (nivel > 3) return '[...]';
      if (Array.isArray(v)) return v.slice(0, 50).map(x => limpar(x, nivel + 1));
      const o = {};
      for (const k of Object.keys(v).slice(0, 60)) { const x = limpar(seguro(() => v[k]), nivel + 1); if (x !== undefined) o[k] = x; }
      return o;
    };
    return JSON.stringify(limpar(md, 0), null, 1);
  }

  const textoValor = v => "'" + v.valor + "'" + (v.opcao ? ' (' + v.opcao + ')' : '');

  const nomeCompleto = r => (r.tabela ? r.tabela + '.' : '') + (r.coluna || r.campo || '');

  function diagnostico(path) {
    return {
      url: location.origin + location.pathname,
      resourceID: seguro(() => new URL(location.href).searchParams.get('resourceID')),
      angular: !!angularDaPagina(),
      caminho: path.slice(0, 15).map(el => {
        const at = [];
        for (const a of Array.from(el.attributes || [])) {
          if (at.length >= 12) break;
          // value/title podem conter dado de cliente: ficam de fora.
          if (!['style', 'value', 'title'].includes(a.name)) at.push(a.name + '=' + String(a.value).slice(0, 40));
        }
        return el.tagName.toLowerCase() + (at.length ? ' [' + at.join(' | ') + ']' : '');
      })
    };
  }

  // ---------- utilidades de tela ----------
  function el(tag, cls, txt) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }

  function criarHost(nome, css) {
    const host = document.createElement(nome);
    const root = host.attachShadow({ mode: 'open' });
    // Cliques na barra e no painel não sobem para a página (o Sankhya não os recebe).
    ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu']
      .forEach(n => root.addEventListener(n, e => e.stopPropagation()));
    const st = document.createElement('style');
    st.textContent = css;
    root.appendChild(st);
    document.documentElement.appendChild(host);
    return { host, root };
  }

  function copiar(texto, depois) {
    const viaTextarea = () => {
      const t = document.createElement('textarea');
      t.value = texto;
      t.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
      document.body.appendChild(t);
      t.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) {}
      t.remove();
      depois(ok);
    };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(texto).then(() => depois(true), viaTextarea);
    else viaTextarea();
  }

  // Executa fn em cada frame da aba (da mesma origem) que tenha o inspetor carregado.
  function emTodosOsFrames(fn) {
    const vistos = new Set();
    const percorrer = w => {
      try { if (w.__inspetorSnk && !vistos.has(w)) { vistos.add(w); fn(w.__inspetorSnk); } } catch (_) {}
      try { for (let i = 0; i < w.frames.length; i++) percorrer(w.frames[i]); } catch (_) {}
    };
    try { percorrer(window.top); } catch (_) {}
    if (!vistos.has(window)) fn(window.__inspetorSnk);
  }
  const fecharPaineisTodos = () => emTodosOsFrames(api => api.fecharPainel());
  const desligarTodos = () => emTodosOsFrames(api => api.desligar());
  function temPainelAberto() {
    let tem = false;
    emTodosOsFrames(api => { if (api.temPainel()) tem = true; });
    return tem;
  }

  // ---------- modo inspeção (mira) ----------
  const CSS_MIRA = [
    ':host{all:initial}',
    '.caixa{position:fixed;display:none;pointer-events:none;z-index:2147483646;border:2px solid #2e7d32;',
    'background:rgba(46,125,50,.08);border-radius:3px;box-sizing:border-box}',
    '.dica{position:fixed;pointer-events:none;z-index:2147483647;max-width:420px;padding:3px 7px;border-radius:4px;',
    'background:#1b5e20;color:#fff;font:600 12px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;',
    'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 6px rgba(0,0,0,.25)}',
    '.dica.vazio{background:#616161;font-weight:400}',
    '.barra{position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;',
    'gap:10px;padding:5px 6px 5px 12px;border-radius:20px;background:#1b5e20;color:#fff;',
    'font:600 12px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;box-shadow:0 3px 10px rgba(0,0,0,.3);cursor:default}',
    '.barra button{all:unset;cursor:pointer;padding:3px 10px;border-radius:14px;background:#fff;color:#1b5e20;font-weight:600}',
    '.barra button:hover{background:#ffebee;color:#b71c1c}'
  ].join('');

  function ligarMira() {
    if (mira) return;
    const { host, root } = criarHost('inspetor-snk-mira', CSS_MIRA);
    const caixa = el('div', 'caixa'), dica = el('div', 'dica vazio');
    dica.style.display = 'none'; // aparece no primeiro movimento do mouse

    // Barra fixa no topo: mostra que a inspeção está ligada e permite desligar com um clique.
    const barra = el('div', 'barra');
    barra.appendChild(el('span', null, 'Inspeção de campos ligada'));
    const desligarBt = el('button', null, 'Desligar (Esc)');
    desligarBt.addEventListener('click', () => desligarTodos());
    barra.appendChild(desligarBt);
    root.append(caixa, dica, barra);

    const cursor = document.createElement('style');
    cursor.textContent = '*{cursor:crosshair!important}';
    (document.head || document.documentElement).appendChild(cursor);

    let pendente = null, quadro = 0;
    // Cliques no painel e na barra seguem normais; o resto é inspeção.
    const dentroDaUI = e => {
      const p = e.composedPath();
      return p.includes(host) || (painel && p.includes(painel.host));
    };
    const dentroDoPainel = dentroDaUI;

    // Com vários frames, a barra fica só no frame onde está o mouse.
    function mostrarBarra(v) { barra.style.display = v ? '' : 'none'; }
    function barraAqui() {
      if (barra.style.display !== 'none' && barra.dataset.unica) return;
      barra.dataset.unica = '1';
      emTodosOsFrames(api => { if (api !== window.__inspetorSnk) api.barra(false); });
      mostrarBarra(true);
    }

    function desenhar(e) {
      const r = resolver(e.path);
      if (r.el) {
        const b = r.el.getBoundingClientRect();
        Object.assign(caixa.style, { display: 'block', left: b.left + 'px', top: b.top + 'px', width: b.width + 'px', height: b.height + 'px' });
      } else {
        caixa.style.display = 'none';
      }
      dica.className = 'dica' + (r.campo ? '' : ' vazio');
      dica.textContent = r.campo
        ? nomeCompleto(r) + (r.valor ? ' = ' + textoValor(r.valor) : '') + (r.rotulo ? ' - ' + r.rotulo : '')
        : 'Nenhum campo aqui';
      const w = dica.offsetWidth, h = dica.offsetHeight;
      let x = e.clientX + 14, y = e.clientY + 16;
      if (x + w > window.innerWidth - 4) x = Math.max(4, e.clientX - w - 10);
      if (y + h > window.innerHeight - 4) y = Math.max(4, e.clientY - h - 10);
      dica.style.left = x + 'px';
      dica.style.top = y + 'px';
    }

    const mover = e => {
      barraAqui();
      if (dentroDoPainel(e)) {
        caixa.style.display = 'none';
        dica.style.display = 'none';
        return;
      }
      dica.style.display = '';
      // composedPath() só vale durante o evento: guardar agora, desenhar no próximo quadro.
      pendente = { path: soElementos(e.composedPath()), clientX: e.clientX, clientY: e.clientY };
      if (!quadro) quadro = requestAnimationFrame(() => { quadro = 0; desenhar(pendente); });
    };
    // Bloqueia o clique para o Sankhya não abrir registro, focar campo etc.
    const bloquear = e => {
      if (dentroDoPainel(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const clicar = e => {
      if (dentroDoPainel(e)) return;
      bloquear(e);
      // A inspeção continua ligada: clicar em outro campo troca o painel.
      const path = soElementos(e.composedPath());
      const x = e.clientX, y = e.clientY;
      fecharPaineisTodos();
      // Esconde contorno e dica até o próximo movimento, para não cobrirem o painel.
      caixa.style.display = 'none';
      dica.style.display = 'none';
      // Durante o clique, a caixa de marcação já aparece trocada; o navegador só desfaz
      // (por causa do preventDefault) depois do evento. Ler o valor depois disso.
      setTimeout(() => {
        const r = resolver(path);
        if (r.campo) mostrarPainel(r, path, x, y);
      }, 0);
    };
    // Primeiro Esc fecha o painel; o segundo desliga a inspeção.
    const tecla = e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (temPainelAberto()) fecharPaineisTodos();
      else desligarTodos();
    };

    const eventos = [
      ['mousemove', mover], ['click', clicar], ['mousedown', bloquear], ['mouseup', bloquear],
      ['pointerdown', bloquear], ['pointerup', bloquear], ['dblclick', bloquear], ['keydown', tecla]
    ];
    eventos.forEach(([n, f]) => window.addEventListener(n, f, true));

    mira = {
      barra(v) { mostrarBarra(v); if (!v) delete barra.dataset.unica; },
      parar() {
        eventos.forEach(([n, f]) => window.removeEventListener(n, f, true));
        if (quadro) cancelAnimationFrame(quadro);
        host.remove();
        cursor.remove();
        mira = null;
      }
    };
  }

  // ---------- painel ----------
  const CSS_PAINEL = [
    ':host{all:initial}',
    '.p{position:fixed;z-index:2147483645;min-width:300px;max-width:440px;background:#fff;color:#1f2933;',
    'font:13px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;border:1px solid #d0d7de;border-radius:8px;',
    'box-shadow:0 8px 24px rgba(0,0,0,.18);overflow:hidden}',
    '.h{display:flex;align-items:center;justify-content:space-between;background:#2e7d32;color:#fff;padding:7px 10px;font-weight:600}',
    '.x{all:unset;cursor:pointer;font-size:16px;line-height:1;padding:0 4px;color:#fff}',
    '.b{padding:10px 12px}',
    '.big{font:600 15px/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#0b3d0e;word-break:break-all;margin-bottom:6px}',
    'table{border-collapse:collapse;width:100%}',
    'td{padding:2px 0;vertical-align:top}',
    'td.k{color:#57606a;white-space:nowrap;padding-right:10px}',
    'td.v{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;word-break:break-all}',
    '.av{margin-top:8px;padding:6px 8px;background:#fff8e1;border:1px solid #ffe08a;border-radius:6px;color:#6b4e00;font-size:12px}',
    '.av div+div{margin-top:3px}',
    '.f{display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px;border-top:1px solid #eaeef2;background:#f6f8fa}',
    '.bt{all:unset;cursor:pointer;padding:4px 9px;border:1px solid #c9d1d9;border-radius:6px;background:#fff;font-size:12px;color:#1f2933}',
    '.bt:hover{border-color:#2e7d32;color:#2e7d32}',
    '.ok{color:#2e7d32;font-size:12px;align-self:center;word-break:break-all}',
    '.dc{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 12px;font-size:11px;color:#57606a;background:#f6f8fa;border-top:1px solid #eaeef2}',
    '.sair{all:unset;cursor:pointer;white-space:nowrap;padding:2px 8px;border:1px solid #e0b4b4;border-radius:5px;background:#fff;color:#b71c1c;font-size:11px}',
    '.sair:hover{background:#ffebee}',
    'tr.vb td{padding-top:4px;padding-bottom:4px}',
    'tr.vb td.v{color:#0b3d0e;font-weight:700}',
    '.opt-l tr.atual td{background:#e8f5e9}',
    '.opt-l tr.cab td{font-size:11px;color:#57606a;background:#f6f8fa;font-weight:600}',
    '.opt{margin-top:10px}',
    '.opt-t{font-weight:600;margin-bottom:4px}',
    '.opt-l{max-height:200px;overflow:auto;border:1px solid #eaeef2;border-radius:6px}',
    '.opt-l td{padding:3px 8px;border-bottom:1px solid #f0f2f4}',
    '.opt-l tr:last-child td{border-bottom:0}',
    '.opt-l td.cv{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;color:#0b3d0e;font-weight:600}'
  ].join('');

  function fecharPainel() {
    if (painel) painel.fechar();
  }

  function mostrarPainel(r, path, x, y) {
    fecharPainel();
    const { host, root } = criarHost('inspetor-snk-painel', CSS_PAINEL);
    const p = el('div', 'p');
    root.appendChild(p);

    const h = el('div', 'h');
    h.appendChild(el('span', null, r.campo ? 'Campo do Sankhya' : 'Tela do Sankhya'));
    const x0 = el('button', 'x', '×');
    x0.title = 'Fechar (Esc)';
    x0.addEventListener('click', fecharPainel);
    h.appendChild(x0);
    p.appendChild(h);

    const b = el('div', 'b');
    p.appendChild(b);
    b.appendChild(el('div', 'big', r.campo ? nomeCompleto(r) : (r.instancia || 'Não identificado')));

    const t = el('table');
    b.appendChild(t);
    const linha = (k, v) => {
      if (v == null || v === '') return;
      const tr = el('tr');
      tr.append(el('td', 'k', k), el('td', 'v', String(v)));
      t.appendChild(tr);
    };
    linha('Descrição', r.rotulo);
    linha('Tabela', r.tabela);
    linha('Coluna', r.coluna);
    if (r.campo && r.campo !== r.coluna) linha('Campo na tela', r.campo);
    linha('Tipo', r.tipo ? (TIPOS[r.tipo] ? r.tipo + ' - ' + TIPOS[r.tipo] : r.tipo) : null);
    if (r.valor) {
      const tr = el('tr', 'vb');
      tr.title = 'Lido de: ' + r.valor.fonte;
      tr.append(el('td', 'k', 'Valor no banco'), el('td', 'v', textoValor(r.valor)));
      t.appendChild(tr);
    }
    linha('Referência', r.referencia);
    linha('Ligação', r.ligacao);
    if (r.campoLigacao) linha('Pelo campo', (r.tabelaLigacao ? r.tabelaLigacao + '.' : '') + r.campoLigacao);
    linha('Instância', r.instancia ? r.instancia + (r.descricaoInstancia && r.descricaoInstancia !== r.instancia ? ' (' + r.descricaoInstancia + ')' : '') : null);
    if (r.adicional) linha('Campo adicional', 'Sim');
    linha('Tela (resourceID)', r.resourceID);
    linha('Achado por', r.origem);

    if (r.opcoes.length) {
      const box = el('div', 'opt');
      box.appendChild(el('div', 'opt-t', 'Opções (' + r.opcoes.length + ')'));
      const cab = el('tr', 'cab');
      cab.append(el('td', null, 'Valor no banco'), el('td', null, 'Opção'));
      const wrap = el('div', 'opt-l'), to = el('table');
      to.appendChild(cab);
      r.opcoes.forEach(o => {
        const tr = el('tr', r.valor && r.valor.valor === o.valor ? 'atual' : null);
        const cv = el('td', 'cv', o.valor || '?');
        if (o.deduzido) cv.title = 'Deduzido: caixa Sim/Não é gravada como S/N';
        if (!o.valor) cv.title = 'A tela não informou o código desta opção';
        tr.append(cv, el('td', null, o.opcao || '-'));
        to.appendChild(tr);
      });
      wrap.appendChild(to);
      box.appendChild(wrap);
      b.appendChild(box);
    }

    const avisos = [];
    if (!r.campo) avisos.push('Nenhum campo neste ponto: mostrando a instância da tela.');
    if (r.campo && !r.temMetadados) avisos.push('A tela não expôs os metadados deste campo: a tabela não pôde ser confirmada.');
    if (r.calculado) avisos.push('Campo calculado: não existe como coluna física.');
    if (avisos.length) {
      const av = el('div', 'av');
      avisos.forEach(a => av.appendChild(el('div', null, a)));
      b.appendChild(av);
    }

    const f = el('div', 'f');
    p.appendChild(f);
    const ok = el('span', 'ok');
    const botao = (rotulo, valor) => {
      if (!valor) return;
      const bt = el('button', 'bt', rotulo);
      bt.addEventListener('click', () => copiar(valor, sucesso => {
        ok.textContent = sucesso ? 'Copiado.' : 'Não foi possível copiar.';
      }));
      f.appendChild(bt);
    };
    if (r.tabela && r.coluna) botao('Copiar TABELA.CAMPO', r.tabela + '.' + r.coluna);
    botao('Copiar tabela', r.tabela);
    botao('Copiar campo', r.coluna);
    if (!r.campo) botao('Copiar instância', r.instancia);
    if (r.valor) {
      botao('Copiar valor', r.valor.valor);
      botao('Copiar WHERE', nomeCompleto(r) + " = '" + r.valor.valor.replace(/'/g, "''") + "'");
    }
    if (r.opcoes.length) {
      botao('Copiar opções', r.opcoes.map(o => (o.valor || '?') + ' = ' + o.opcao).join('\n'));
      const q = s => "'" + String(s).replace(/'/g, "''") + "'";
      botao('Copiar CASE', 'CASE ' + nomeCompleto(r) + '\n' +
        r.opcoes.filter(o => o.valor).map(o => '  WHEN ' + q(o.valor) + ' THEN ' + q(o.opcao)).join('\n') + '\nEND');
    }
    if (!r.tabela) botao('Copiar diagnóstico', JSON.stringify(diagnostico(path), null, 1));
    if (r.metadados && r.opcoes.length) botao('Copiar metadados', resumoMetadados(r.metadados));
    f.appendChild(ok);
    const dc = el('div', 'dc');
    dc.appendChild(el('span', null, 'Clique em outro campo para trocar. Esc fecha o painel.'));
    const sair = el('button', 'sair', 'Desligar inspeção');
    sair.addEventListener('click', () => desligarTodos());
    dc.appendChild(sair);
    p.appendChild(dc);

    // Posiciona perto do clique, sem sair da janela.
    const w = p.offsetWidth, ht = p.offsetHeight;
    p.style.left = Math.max(8, Math.min(x + 8, window.innerWidth - w - 8)) + 'px';
    p.style.top = Math.max(8, Math.min(y + 8, window.innerHeight - ht - 8)) + 'px';

    const esc = e => { if (e.key === 'Escape') fecharPainel(); };
    const fora = e => { if (!e.composedPath().includes(host)) fecharPainel(); };
    document.addEventListener('keydown', esc, true);
    setTimeout(() => document.addEventListener('mousedown', fora, true), 0);

    painel = {
      host,
      fechar() {
        document.removeEventListener('keydown', esc, true);
        document.removeEventListener('mousedown', fora, true);
        host.remove();
        painel = null;
      }
    };
  }

  // ---------- entrada chamada pelo background ----------
  const ehTelaSankhya = () => !!angularDaPagina() || !!document.querySelector('sk-form-item, [col-id]');

  function ligar() {
    if (!ehTelaSankhya()) return false;
    ligarMira();
    return true;
  }

  function desligar() {
    if (mira) mira.parar();
    fecharPainel();
  }

  function acionar(modo) {
    // Clique direito: mostra o campo clicado e deixa a inspeção ligada para os próximos.
    if (modo === 'menu') {
      const u = ultimoMenu && Date.now() - ultimoMenu.quando < 15000 ? ultimoMenu : null;
      ultimoMenu = null;
      if (!ehTelaSankhya()) return 'sem-sankhya';
      emTodosOsFrames(api => api.ligar());
      if (u) {
        fecharPaineisTodos();
        mostrarPainel(resolver(u.path), u.path, u.x, u.y);
        return 'painel';
      }
      return 'mira';
    }
    // Ícone/atalho: liga ou desliga.
    if (mira) { desligar(); return 'parado'; }
    return ligar() ? 'mira' : 'sem-sankhya';
  }

  window.__inspetorSnk = {
    acionar,
    ligar,
    desligar,
    fecharPainel,
    temPainel: () => !!painel,
    barra: v => { if (mira) mira.barra(v); },
    parar: desligar,
    // Para testar pelo DevTools: __inspetorSnk.resolver($0)
    resolver: alvo => resolver(caminhoDe(alvo))
  };
})();
