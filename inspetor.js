// Inspetor de Campos (Sankhya)
// Injetado na página só quando você aciona a extensão (ícone, atalho ou clique direito).
//
// Por padrão, só lê os metadados que a própria tela já carregou:
//   - nenhuma requisição de rede;
//   - nada é gravado nem guardado;
//   - todo texto vai para a tela por textContent (nunca innerHTML).
//
// Exceção opcional: com a chave "Dicionário" ligada na barra (desligada a cada carga da página),
// faz consultas SELECT fixas ao dicionário de dados (TDDCAM, TDDOPC, TDDINS) e ao catálogo do
// banco, pelo serviço DbExplorerSP.executeQuery do próprio Sankhya, com a sua sessão.
// Todo o código que acessa a rede está no bloco "dicionário de dados" (função consultar).
(() => {
  'use strict';
  if (window.__inspetorSnk) return;

  const NOME_OK = /^[A-Za-z0-9_.]+$/;
  const COLUNAS_IGNORADAS = /^(checkbox|cbx|0)$/i;
  const TIPOS = {
    I: 'Inteiro', F: 'Decimal', S: 'Texto', D: 'Data', H: 'Data e hora',
    T: 'Hora', C: 'Texto longo (CLOB)', B: 'Binário (BLOB)'
  };

  const cfg = { dicionario: false, raiox: false };
  let ultimoMenu = null; // { path, x, y, quando } do último clique direito
  let mira = null;       // modo inspeção ligado (com a barra)
  let painel = null;     // painel aberto

  // Depois da primeira vez, o clique direito já aponta o campo direto.
  window.addEventListener('contextmenu', e => {
    ultimoMenu = { path: soElementos(e.composedPath()), x: e.clientX, y: e.clientY, quando: Date.now() };
  }, true);

  // =====================================================================
  // Leitura dos metadados da tela
  // =====================================================================
  function seguro(fn, padrao = null) {
    try { const v = fn(); return v === undefined ? padrao : v; } catch (_) { return padrao; }
  }
  const soElementos = path => path.filter(n => n && n.nodeType === 1);
  const normalizar = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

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

  function campoDoFormItem(fi) {
    for (const s of escopos(fi)) {
      const p = seguro(() => s.properties);
      if (p && typeof p.fieldName === 'string' && p.fieldName) {
        return { campo: p.fieldName, rotulo: p.description || null, ds: datasetDoEscopo(s), el: fi, origem: 'formulário' };
      }
    }
    return null;
  }

  function colunaValida(col) {
    return !!col && NOME_OK.test(col) && !COLUNAS_IGNORADAS.test(col);
  }

  // Sobe pelo caminho do clique até achar algo que identifique um campo.
  function acharCampo(path) {
    for (let i = 0; i < path.length && i < 40; i++) {
      const el = path[i];
      if (!el.tagName || !el.getAttribute) continue;

      // Formulário HTML5: o nome do campo está no escopo do <sk-form-item>.
      if (el.tagName.toLowerCase() === 'sk-form-item') {
        const c = campoDoFormItem(el);
        if (c) return c;
      }

      // Grade (ag-grid): col-id da célula ou do cabeçalho é o nome do campo.
      const col = el.getAttribute('col-id');
      if (colunaValida(col)) return { campo: col, rotulo: null, ds: null, el, origem: 'grade' };

      // Outras telas sk-* e componentes.
      for (const nome of ['sk-field-name', 'field-name', 'data-field-name', 'fieldname', 'data-field']) {
        const v = el.getAttribute(nome);
        if (v && NOME_OK.test(v)) return { campo: v, rotulo: null, ds: null, el, origem: 'atributo ' + nome };
      }
    }
    return null;
  }

  // Todos os campos da tela (deste frame): itens do formulário e colunas da grade.
  function camposDaTela() {
    const out = [];
    document.querySelectorAll('sk-form-item').forEach(fi => {
      const c = campoDoFormItem(fi);
      if (c) out.push(c);
    });
    document.querySelectorAll('.ag-header-cell[col-id]').forEach(h => {
      const col = h.getAttribute('col-id');
      if (!colunaValida(col)) return;
      const tx = h.querySelector('.ag-header-cell-text');
      out.push({ campo: col, rotulo: tx ? tx.textContent.trim() : null, ds: null, el: h, origem: 'grade' });
    });
    return out;
  }

  // ---------- lista de opções ----------
  // O Sankhya usa formatos diferentes conforme o campo:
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
    return ordenarOpcoes(itens);
  }
  const ordenarOpcoes = itens => itens.sort((a, b) => (a.valor || a.opcao).localeCompare(b.valor || b.opcao, 'pt-BR', { numeric: true }));

  // ---------- informação completa de um campo ----------
  function dsDoAchado(achado, path) {
    let ds = achado && achado.ds;
    if (!ds && achado && achado.el.closest) {
      const grade = achado.el.closest('sk-datagrid, [sk-datagrid]');
      if (grade) ds = datasetEm([grade], 1);
    }
    if (!ds && achado) ds = datasetEm(caminhoDe(achado.el));
    if (!ds && path) ds = datasetEm(path);
    return ds;
  }

  function infoCampo(achado, path) {
    const ds = dsDoAchado(achado, path);
    const r = {
      campo: achado ? achado.campo : null,
      origem: achado ? achado.origem : null,
      el: achado ? achado.el : null,
      achado, ds,
      instancia: seguro(() => ds.getEntityName()),
      descricaoInstancia: seguro(() => ds.getEntityDescription()),
      resourceID: seguro(() => new URL(location.href).searchParams.get('resourceID')),
      tabela: null, coluna: null, rotulo: achado ? achado.rotulo : null, tipo: null,
      referencia: null, ligacao: null, relacao: null, campoLigacao: null, tabelaLigacao: null, pkLigacao: null,
      calculado: false, adicional: false, opcoes: [], fonteOpcoes: null, valor: null, temMetadados: false
    };
    if (!achado) return r;

    const campo = achado.campo;
    r.coluna = campo.split('.').pop();
    if (campo.includes('.')) r.relacao = r.ligacao = campo.split('.')[0];

    const md = ds && typeof ds.getFieldMetadata === 'function' ? seguro(() => ds.getFieldMetadata(campo)) : null;
    if (!md) return r;

    r.temMetadados = true;
    r.metadados = md;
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
    if (r.relacao) {
      r.campoLigacao = md.codeFieldName || null;
      const mdCod = r.campoLigacao ? seguro(() => ds.getFieldMetadata(r.campoLigacao)) : null;
      r.tabelaLigacao = (mdCod && mdCod.tableName) || null;
      r.pkLigacao = (mdCod && mdCod.fk && mdCod.fk.targetField) || null;
      if (md.relationEntityName && md.relationEntityName !== r.relacao) r.ligacao += ' (' + md.relationEntityName + ')';
    }
    r.opcoes = opcoes(md.options);
    if (r.opcoes.length) r.fonteOpcoes = 'tela';
    r.valor = valorDoBanco(r);
    return r;
  }

  const resolver = path => infoCampo(acharCampo(path), path);

  // Cache por elemento, para o raio-x e a busca não recalcularem a cada quadro.
  const cacheInfo = new WeakMap();
  function infoEmCache(c) {
    const x = cacheInfo.get(c.el);
    if (x && x.campo === c.campo) return x.r;
    const r = infoCampo(c, null);
    cacheInfo.set(c.el, { campo: c.campo, r });
    return r;
  }

  // =====================================================================
  // Valor gravado no banco (campos de lista e caixas de marcação)
  // =====================================================================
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

  function valorDoBanco(r) {
    const achado = r.achado, el = achado && achado.el;
    if (!el) return null;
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
        if (o.opcao && partes.includes(normalizar(o.opcao))) return { valor: o.valor, opcao: o.opcao, fonte: 'texto da tela' };
      }
      for (const o of r.opcoes) {
        if (t === normalizar(o.valor)) return { valor: o.valor, opcao: o.opcao, fonte: 'texto da tela' };
      }
    }

    // Formulário: o registro atual do dataset é o mesmo do formulário. Na grade não vale (seria a linha selecionada).
    if (achado.origem === 'formulário' && r.ds && typeof r.ds.getFieldValue === 'function') {
      const v = seguro(() => r.ds.getFieldValue(achado.campo));
      if (v != null && v !== '') return porOpcao(v, 'registro atual');
    }
    return null;
  }

  // =====================================================================
  // WHERE do registro aberto (chave primária + valores)
  // =====================================================================
  const METODOS_PK = ['getPrimaryKey', 'getPrimaryKeys', 'getPKFields', 'getPkFields', 'getPrimaryKeyFields', 'getKeyFields'];
  const METODOS_MDS = ['getFieldsMetadata', 'getFieldsMetadataList', 'getAllFieldsMetadata'];
  const FLAGS_PK = ['primaryKey', 'isPrimaryKey', 'pk', 'isPK', 'isPk', 'isKey'];

  function nomesDe(v) {
    if (!v) return [];
    if (typeof v === 'string') return [v];
    if (Array.isArray(v)) return v.map(x => typeof x === 'string' ? x : (x && (x.name || x.fieldName || x.id))).filter(x => typeof x === 'string');
    if (typeof v === 'object') return Object.keys(v);
    return [];
  }

  // A chave primária pelos metadados que a tela expõe. Os nomes variam entre versões do Sankhya,
  // então tenta alguns; se nada servir, devolve [] (aí só o dicionário resolve).
  function chaveDoDataset(ds, camposConhecidos) {
    if (!ds) return [];
    for (const m of METODOS_PK) {
      if (typeof seguro(() => ds[m]) !== 'function') continue;
      const n = nomesDe(seguro(() => ds[m]())).filter(x => NOME_OK.test(x));
      if (n.length) return n;
    }
    let mds = [];
    for (const m of METODOS_MDS) {
      if (typeof seguro(() => ds[m]) !== 'function') continue;
      const v = seguro(() => ds[m]());
      if (v && typeof v === 'object') { mds = Array.isArray(v) ? v.slice() : Object.values(v); break; }
    }
    for (const c of camposConhecidos) { const md = seguro(() => ds.getFieldMetadata(c)); if (md) mds.push(md); }
    const nomes = [];
    for (const md of mds) {
      if (!md || typeof md !== 'object') continue;
      const ehPk = FLAGS_PK.some(f => { const v = seguro(() => md[f]); return v === true || v === 'S'; });
      const id = seguro(() => md.id);
      if (ehPk && typeof id === 'string' && NOME_OK.test(id) && !nomes.includes(id)) nomes.push(id);
    }
    return nomes;
  }

  function valorNoRegistro(ds, campo) {
    let v = typeof seguro(() => ds.getFieldValue) === 'function' ? seguro(() => ds.getFieldValue(campo)) : null;
    if (v == null || v === '') {
      for (const fi of document.querySelectorAll('sk-form-item')) {
        const c = campoDoFormItem(fi);
        if (c && c.campo === campo) {
          const inp = fi.querySelector('input:not([type=checkbox]):not([type=hidden]), textarea');
          if (inp && inp.value !== '') v = inp.value;
          break;
        }
      }
    }
    if (v && typeof v === 'object' && !(v instanceof Date)) v = seguro(() => v.value ?? v.id ?? null);
    return v;
  }

  function literalSql(v, md) {
    if (v instanceof Date) {
      const p = n => String(n).padStart(2, '0');
      return "'" + p(v.getDate()) + '/' + p(v.getMonth() + 1) + '/' + v.getFullYear() + "'";
    }
    const s = String(v).trim();
    const tipo = md && (md.dataType || md.userType);
    if ((typeof v === 'number' || tipo === 'I' || tipo === 'F') && /^-?\d+([.,]\d+)?$/.test(s)) return s.replace(',', '.');
    return "'" + s.replace(/'/g, "''") + "'";
  }

  // Devolve { partes: [{coluna, literal}], fonte } ou { erro }.
  async function whereDoRegistro(r) {
    const ds = r.ds;
    if (!ds || !r.tabela) return { erro: 'sem dataset ou tabela' };
    const conhecidos = camposDaTela().filter(c => dsDoAchado(c, null) === ds).map(c => c.campo);
    let pk = chaveDoDataset(ds, conhecidos), fonte = 'metadados da tela';
    if (!pk.length && cfg.dicionario) {
      pk = await dic.pk(r.tabela).catch(() => []);
      fonte = 'catálogo do banco';
    }
    if (!pk.length) return { erro: 'chave primária não identificada' + (cfg.dicionario ? '' : ' (ligue o Dicionário na barra)') };
    const partes = [];
    for (const c of pk) {
      const v = valorNoRegistro(ds, c);
      if (v == null || v === '') return { erro: 'sem valor de ' + c + ' no registro aberto' };
      partes.push({ coluna: c, literal: literalSql(v, seguro(() => ds.getFieldMetadata(c))) });
    }
    return { partes, fonte };
  }

  const textoWhere = (w, prefixo) => w.partes.map(p => prefixo + '.' + p.coluna + ' = ' + p.literal).join('\n  AND ');

  // =====================================================================
  // Dicionário de dados (opcional; única parte que acessa a rede)
  // =====================================================================
  const dic = (() => {
    const cache = new Map();
    const nomeOk = s => typeof s === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(s);
    const q = s => "'" + String(s).toUpperCase() + "'"; // só depois de nomeOk

    function consultar(sql) {
      if (cache.has(sql)) return cache.get(sql);
      const p = fetch('/mge/service.sbr?serviceName=DbExplorerSP.executeQuery&outputType=json', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json; charset=UTF-8', Accept: 'application/json' },
        body: JSON.stringify({ serviceName: 'DbExplorerSP.executeQuery', requestBody: { sql } })
      }).then(r => r.text()).then(t => {
        let j;
        try { j = JSON.parse(t); } catch (_) { throw new Error('resposta inesperada do servidor'); }
        if (String(j.status) !== '1') throw new Error(j.statusMessage || 'consulta recusada (sem acesso ao DbExplorer?)');
        const rb = j.responseBody || {}, md = rb.fieldsMetadata || [];
        return (rb.rows || []).map(linha => {
          const o = {};
          md.forEach((c, i) => { o[String(c.name).toUpperCase()] = linha[i]; });
          return o;
        });
      });
      p.catch(() => cache.delete(sql));
      cache.set(sql, p);
      return p;
    }

    let banco = null;
    function tipoBanco() {
      if (!banco) {
        banco = consultar('SELECT 1 AS X FROM DUAL').then(() => 'oracle', () => consultar('SELECT 1 AS X').then(() => 'sqlserver'));
        banco.catch(() => { banco = null; });
      }
      return banco;
    }

    return {
      async campo(tab, col) {
        if (!nomeOk(tab) || !nomeOk(col)) return null;
        const r = await consultar('SELECT DESCRCAMPO, TIPCAMPO, CALCULADO, ADICIONAL FROM TDDCAM WHERE NOMETAB = ' + q(tab) + ' AND NOMECAMPO = ' + q(col));
        return r[0] || null;
      },
      async opcoes(tab, col) {
        if (!nomeOk(tab) || !nomeOk(col)) return [];
        const r = await consultar('SELECT O.VALOR, O.OPCAO FROM TDDOPC O INNER JOIN TDDCAM C ON C.NUCAMPO = O.NUCAMPO ' +
          'WHERE C.NOMETAB = ' + q(tab) + ' AND C.NOMECAMPO = ' + q(col));
        return ordenarOpcoes(r.map(o => ({ valor: o.VALOR != null ? String(o.VALOR) : '', opcao: o.OPCAO != null ? String(o.OPCAO) : '' })));
      },
      async tabelaDaInstancia(inst) {
        if (!nomeOk(inst)) return null;
        const r = await consultar("SELECT NOMETAB, DESCRINSTANCIA FROM TDDINS WHERE NOMEINSTANCIA = '" + inst + "'");
        return r[0] || null;
      },
      async pk(tab) {
        if (!nomeOk(tab)) return [];
        const sql = (await tipoBanco()) === 'oracle'
          ? 'SELECT C.COLUMN_NAME AS COLUNA FROM USER_CONSTRAINTS K INNER JOIN USER_CONS_COLUMNS C ' +
            'ON C.CONSTRAINT_NAME = K.CONSTRAINT_NAME AND C.TABLE_NAME = K.TABLE_NAME ' +
            "WHERE K.TABLE_NAME = " + q(tab) + " AND K.CONSTRAINT_TYPE = 'P' ORDER BY C.POSITION"
          : 'SELECT KU.COLUMN_NAME AS COLUNA FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS TC ' +
            'INNER JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE KU ON KU.CONSTRAINT_NAME = TC.CONSTRAINT_NAME AND KU.TABLE_NAME = TC.TABLE_NAME ' +
            "WHERE TC.TABLE_NAME = " + q(tab) + " AND TC.CONSTRAINT_TYPE = 'PRIMARY KEY' ORDER BY KU.ORDINAL_POSITION";
        return (await consultar(sql)).map(x => String(x.COLUNA)).filter(nomeOk);
      },
      async objetos(tab) {
        if (!nomeOk(tab)) return null;
        const tipo = await tipoBanco();
        let sqlTrg, sqlDep;
        if (tipo === 'oracle') {
          sqlTrg = 'SELECT T.TRIGGER_NAME AS NOME, T.TRIGGERING_EVENT AS EVENTO, T.TRIGGER_TYPE AS MOMENTO, T.STATUS AS STATUS, O.STATUS AS VALIDO ' +
            "FROM USER_TRIGGERS T LEFT JOIN USER_OBJECTS O ON O.OBJECT_NAME = T.TRIGGER_NAME AND O.OBJECT_TYPE = 'TRIGGER' " +
            'WHERE T.TABLE_NAME = ' + q(tab) + ' ORDER BY T.TRIGGER_NAME';
          sqlDep = 'SELECT D.NAME AS NOME, D.TYPE AS TIPO, O.STATUS AS VALIDO FROM USER_DEPENDENCIES D ' +
            'LEFT JOIN USER_OBJECTS O ON O.OBJECT_NAME = D.NAME AND O.OBJECT_TYPE = D.TYPE ' +
            "WHERE D.REFERENCED_NAME = " + q(tab) + " AND D.REFERENCED_TYPE = 'TABLE' ORDER BY D.TYPE, D.NAME";
        } else {
          sqlTrg = 'SELECT T.NAME AS NOME, E.TYPE_DESC AS EVENTO, ' +
            "CASE WHEN T.IS_INSTEAD_OF_TRIGGER = 1 THEN 'INSTEAD OF' ELSE 'AFTER' END AS MOMENTO, " +
            "CASE WHEN T.IS_DISABLED = 1 THEN 'DISABLED' ELSE 'ENABLED' END AS STATUS, 'VALID' AS VALIDO " +
            'FROM SYS.TRIGGERS T INNER JOIN SYS.TRIGGER_EVENTS E ON E.OBJECT_ID = T.OBJECT_ID ' +
            'WHERE T.PARENT_ID = OBJECT_ID(' + q(tab) + ') ORDER BY T.NAME';
          sqlDep = "SELECT DISTINCT O.NAME AS NOME, O.TYPE_DESC AS TIPO, 'VALID' AS VALIDO FROM SYS.SQL_EXPRESSION_DEPENDENCIES D " +
            'INNER JOIN SYS.OBJECTS O ON O.OBJECT_ID = D.REFERENCING_ID ' +
            'WHERE D.REFERENCED_ID = OBJECT_ID(' + q(tab) + ') ORDER BY O.TYPE_DESC, O.NAME';
        }
        const trg = await consultar(sqlTrg);
        const porNome = new Map();
        for (const t of trg) { // SQL Server devolve uma linha por evento
          const x = porNome.get(t.NOME);
          if (x) x.evento += ' OR ' + t.EVENTO;
          else porNome.set(t.NOME, { nome: t.NOME, evento: t.EVENTO, momento: t.MOMENTO, ativo: t.STATUS === 'ENABLED', valido: t.VALIDO !== 'INVALID' });
        }
        const dep = (await consultar(sqlDep)).filter(d => !porNome.has(d.NOME))
          .map(d => ({ nome: d.NOME, tipo: String(d.TIPO || '').replace(/_/g, ' '), valido: d.VALIDO !== 'INVALID' }));
        return { banco: tipo === 'oracle' ? 'Oracle' : 'SQL Server', triggers: Array.from(porNome.values()), dependentes: dep };
      }
    };
  })();

  // Completa a informação do campo pelo dicionário (só com a chave ligada).
  async function complementar(r) {
    const erros = [];
    try {
      if (!r.tabela && r.instancia && !r.relacao) {
        const t = await dic.tabelaDaInstancia(r.instancia);
        if (t) { r.tabela = t.NOMETAB; r.descricaoInstancia = r.descricaoInstancia || t.DESCRINSTANCIA; }
      }
      if (r.tabela && r.coluna) {
        const c = await dic.campo(r.tabela, r.coluna);
        if (c) {
          r.descricaoDicionario = c.DESCRCAMPO || null;
          r.rotulo = r.rotulo || c.DESCRCAMPO;
          r.tipo = r.tipo || c.TIPCAMPO;
          if (c.CALCULADO === 'S') r.calculado = true;
          if (c.ADICIONAL === 'S') r.adicional = true;
        } else if (!r.calculado) {
          erros.push('Campo não está no TDDCAM da tabela ' + r.tabela + '.');
        }
        const ops = await dic.opcoes(r.tabela, r.coluna);
        if (ops.length) { r.opcoes = ops; r.fonteOpcoes = 'TDDOPC'; r.valor = valorDoBanco(r); }
      }
      if (r.origem === 'formulário' && (!r.where || r.where.erro)) r.where = await whereDoRegistro(r);
    } catch (e) {
      erros.push('Dicionário: ' + (e && e.message ? e.message : e));
    }
    r.dic = { erros };
  }

  // =====================================================================
  // Gerar SELECT da tela
  // =====================================================================
  function aliasPara(tabela, usados) {
    let base = /^T[A-Z]{2}[A-Z0-9_]+$/.test(tabela) && tabela.length > 4 ? tabela.slice(3) : tabela;
    base = base.slice(0, 6) || 'T';
    let a = base, i = 2;
    while (usados.has(a)) a = base + i++;
    usados.add(a);
    return a;
  }

  function moda(lista) {
    const n = new Map();
    lista.forEach(x => n.set(x, (n.get(x) || 0) + 1));
    let melhor = null, max = 0;
    n.forEach((c, x) => { if (c > max) { max = c; melhor = x; } });
    return melhor;
  }

  async function gerarSelect() {
    const campos = [];
    emTodosOsFrames(api => { for (const r of api.campos()) campos.push(r); });
    if (!campos.length) return '-- Nenhum campo encontrado nesta tela.';

    const grupos = new Map();
    for (const r of campos) {
      const k = r.instancia || r.tabela || '(sem instância)';
      if (!grupos.has(k)) grupos.set(k, []);
      grupos.get(k).push(r);
    }

    const blocos = [];
    for (const [inst, g] of grupos) {
      const base = moda(g.filter(r => !r.relacao && r.tabela && !r.calculado).map(r => r.tabela)) ||
        moda(g.filter(r => r.tabela).map(r => r.tabelaLigacao || r.tabela));
      if (!base) {
        blocos.push('-- ' + inst + ': nenhum campo com metadados (' + g.map(r => r.campo).join(', ') + ')');
        continue;
      }
      const usados = new Set(), aliasRel = new Map();
      const ab = aliasPara(base, usados);
      const cols = [], joins = [], calculados = [], semMeta = [], vistos = new Set();

      for (const r of g) {
        if (!r.temMetadados || !r.tabela) { if (!semMeta.includes(r.campo)) semMeta.push(r.campo); continue; }
        if (r.calculado) { if (!calculados.some(c => c.coluna === r.coluna)) calculados.push(r); continue; }
        let expr, extra = '';
        if (r.relacao) {
          let aj = aliasRel.get(r.relacao);
          if (!aj) {
            aj = aliasPara(r.tabela, usados);
            aliasRel.set(r.relacao, aj);
            const cod = r.campoLigacao, pk = r.pkLigacao || cod;
            const origem = !r.tabelaLigacao || r.tabelaLigacao === base ? ab : r.tabelaLigacao;
            joins.push('LEFT JOIN ' + r.tabela + ' ' + aj + ' ON ' + aj + '.' + (pk || '?') + ' = ' + origem + '.' + (cod || '?') +
              (r.pkLigacao && cod ? '' : '  -- conferir as colunas da ligação') + '  -- ' + r.ligacao);
          }
          expr = aj + '.' + r.coluna;
        } else if (r.tabela === base) {
          expr = ab + '.' + r.coluna;
        } else {
          expr = r.tabela + '.' + r.coluna;
          extra = ' (tabela ' + r.tabela + ' sem ligação conhecida)';
        }
        if (vistos.has(expr)) continue;
        vistos.add(expr);
        const ops = r.opcoes.filter(o => o.valor).map(o => o.valor + '=' + o.opcao);
        cols.push({ expr, com: (r.rotulo || '') + extra + (ops.length ? ' [' + ops.join(', ') + ']' : '') });
      }

      if (!cols.length) continue;
      const largura = Math.max(...cols.map(c => c.expr.length)) + 2;
      const linhas = [];
      const desc = g.find(r => r.descricaoInstancia);
      linhas.push('-- ' + inst + (desc && desc.descricaoInstancia !== inst ? ' (' + desc.descricaoInstancia + ')' : '') +
        (g[0].resourceID ? ' - tela ' + g[0].resourceID : ''));
      linhas.push('SELECT');
      cols.forEach((c, i) => {
        const e = c.expr + (i < cols.length - 1 ? ',' : '');
        linhas.push('  ' + (c.com ? e.padEnd(largura) + '-- ' + c.com : e));
      });
      linhas.push('FROM ' + base + ' ' + ab);
      joins.forEach(j => linhas.push(j));

      const doForm = g.find(r => r.origem === 'formulário' && r.ds && r.tabela === base);
      if (doForm) {
        const w = await (doForm.calcularWhere ? doForm.calcularWhere() : whereDoRegistro(doForm));
        if (w.partes) linhas.push('-- WHERE ' + textoWhere(w, ab).replace(/\n  AND /g, ' AND ') + '   -- registro aberto (' + w.fonte + ')');
        else linhas.push('-- WHERE do registro aberto: ' + w.erro);
      }
      if (calculados.length) linhas.push('-- Calculados na tela (não existem no banco): ' + calculados.map(r => r.coluna + (r.rotulo ? ' (' + r.rotulo + ')' : '')).join(', '));
      if (semMeta.length) linhas.push('-- Sem metadados (não incluídos): ' + semMeta.join(', '));
      blocos.push(linhas.join('\n'));
    }
    return blocos.join('\n\n') || '-- Nenhum campo com tabela identificada nesta tela.';
  }

  // =====================================================================
  // Utilidades de tela
  // =====================================================================
  const textoValor = v => "'" + v.valor + "'" + (v.opcao ? ' (' + v.opcao + ')' : '');
  const nomeCompleto = r => (r.tabela ? r.tabela + '.' : '') + (r.coluna || r.campo || '');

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

  function el(tag, cls, txt) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }

  function criarHost(nome, css) {
    const host = document.createElement(nome);
    const root = host.attachShadow({ mode: 'open' });
    // Cliques e teclas na barra e no painel não sobem para a página (o Sankhya não os recebe).
    ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu', 'keydown', 'keyup', 'keypress']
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

  const visivel = r => r && r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;

  // Ponto (x,y) dentro de todo ancestral que corta conteúdo (overflow != visible)?
  function naoCortado(el, x, y, cache) {
    for (let n = el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      let r = cache.get(n);
      if (r === undefined) {
        const cs = getComputedStyle(n);
        r = cs.overflowX !== 'visible' || cs.overflowY !== 'visible' ? n.getBoundingClientRect() : null;
        cache.set(n, r);
      }
      if (r && (x < r.left - 1 || x > r.right + 1 || y < r.top - 1 || y > r.bottom + 1)) return false;
    }
    return true;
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

  // =====================================================================
  // Modo inspeção: mira, barra de ferramentas, raio-x e busca
  // =====================================================================
  const CSS_MIRA = [
    ':host{all:initial}',
    '.camada{position:fixed;inset:0;pointer-events:none;z-index:2147483644}',
    '.rx{position:fixed;pointer-events:auto;cursor:copy;font:600 10px/14px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;',
    'color:#fff;background:rgba(46,125,50,.92);padding:0 4px;border-radius:3px;white-space:nowrap;box-shadow:0 1px 2px rgba(0,0,0,.25)}',
    '.rx.lig{background:rgba(21,101,192,.92)}',
    '.rx.calc{background:rgba(97,97,97,.92)}',
    '.rx.cp{background:#f9a825;color:#1f2933}',
    '.achado{position:fixed;border:2px solid #f9a825;background:rgba(249,168,37,.14);border-radius:3px;box-sizing:border-box}',
    '.achado.atual{border:3px solid #e65100;background:rgba(230,81,0,.18)}',
    '.caixa{position:fixed;display:none;pointer-events:none;z-index:2147483646;border:2px solid #2e7d32;',
    'background:rgba(46,125,50,.08);border-radius:3px;box-sizing:border-box}',
    '.dica{position:fixed;pointer-events:none;z-index:2147483647;max-width:480px;padding:3px 7px;border-radius:4px;',
    'background:#1b5e20;color:#fff;font:600 12px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;',
    'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 6px rgba(0,0,0,.25)}',
    '.dica.vazio{background:#616161;font-weight:400}',
    '.barra{position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;flex-wrap:wrap;',
    'align-items:center;justify-content:center;gap:6px;max-width:96vw;box-sizing:border-box;padding:5px 6px 5px 12px;border-radius:20px;',
    'background:#1b5e20;color:#fff;font:600 12px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;box-shadow:0 3px 10px rgba(0,0,0,.3);cursor:default}',
    '.barra button{all:unset;cursor:pointer;padding:3px 10px;border-radius:14px;background:#fff;color:#1b5e20;font-weight:600;white-space:nowrap}',
    '.barra button:hover{background:#e8f5e9}',
    '.barra button.on{background:#a5d6a7;color:#0b3d0e}',
    '.barra button.sair:hover{background:#ffebee;color:#b71c1c}',
    '.barra input[type=search]{all:unset;cursor:text;width:170px;padding:3px 10px;border-radius:14px;background:#fff;color:#1f2933;font-weight:400}',
    '.barra .cont{font-weight:400;min-width:0;cursor:pointer;text-decoration:underline dotted}',
    '.barra .cont:empty{display:none}',
    '.barra label{display:flex;align-items:center;gap:4px;cursor:pointer;font-weight:400;white-space:nowrap}',
    '.barra label input{cursor:pointer;margin:0}',
    '.barra label.on{color:#ffe082;font-weight:600}'
  ].join('');

  function ligarMira() {
    if (mira) return;
    const { host, root } = criarHost('inspetor-snk-mira', CSS_MIRA);
    const camada = el('div', 'camada');
    const caixa = el('div', 'caixa'), dica = el('div', 'dica vazio');
    dica.style.display = 'none'; // aparece no primeiro movimento do mouse

    // ---------- barra de ferramentas ----------
    const barra = el('div', 'barra');
    barra.appendChild(el('span', null, 'Inspeção ligada'));
    const busca = el('input');
    busca.type = 'search';
    busca.placeholder = 'Buscar campo...';
    busca.title = 'Procura por descrição, nome do campo ou TABELA.COLUNA. Enter vai para o próximo.';
    const cont = el('span', 'cont');
    cont.title = 'Clique para ver a lista dos campos encontrados';
    const btRaiox = el('button', null, 'Raio-x');
    btRaiox.title = 'Mostra o nome físico sobre todos os campos e colunas. Clique numa etiqueta para copiar.';
    const btSelect = el('button', null, 'Gerar SELECT');
    btSelect.title = 'Monta um SELECT com os campos desta tela';
    const lbDic = el('label');
    const ckDic = el('input');
    ckDic.type = 'checkbox';
    lbDic.title = 'Consulta o dicionário de dados (TDDCAM, TDDOPC, TDDINS) e o catálogo do banco pelo DbExplorer, com a sua sessão. ' +
      'Só SELECT. Desliga sozinho ao recarregar a página.';
    lbDic.append(ckDic, el('span', null, 'Dicionário'));
    const btSair = el('button', 'sair', 'Desligar (Esc)');
    barra.append(busca, cont, btRaiox, btSelect, lbDic, btSair);
    root.append(camada, caixa, dica, barra);

    const cursor = document.createElement('style');
    cursor.textContent = '*{cursor:crosshair!important}';
    (document.head || document.documentElement).appendChild(cursor);

    const estado = { busca: [], atual: -1 };
    let resultados = [], posicao = -1, timerBusca = 0;

    function sincronizar() {
      btRaiox.classList.toggle('on', cfg.raiox);
      ckDic.checked = cfg.dicionario;
      lbDic.classList.toggle('on', cfg.dicionario);
    }
    sincronizar();

    btSair.addEventListener('click', () => desligarTodos());
    btRaiox.addEventListener('click', () => { const v = !cfg.raiox; emTodosOsFrames(api => api.config({ raiox: v })); });
    ckDic.addEventListener('change', () => { const v = ckDic.checked; emTodosOsFrames(api => api.config({ dicionario: v })); });
    btSelect.addEventListener('click', () => {
      btSelect.textContent = 'Gerando...';
      gerarSelect().then(sql => mostrarTexto('SELECT da tela', sql), e => mostrarTexto('SELECT da tela', '-- Erro: ' + (e && e.message ? e.message : e)))
        .finally(() => { btSelect.textContent = 'Gerar SELECT'; });
    });

    function executarBusca() {
      resultados = [];
      posicao = -1;
      const q = busca.value;
      emTodosOsFrames(api => api.buscar(q).forEach((it, i) => resultados.push(Object.assign({ api, i }, it))));
      const vis = resultados.filter(x => !x.oculto).length, ocu = resultados.length - vis;
      cont.textContent = !q.trim() ? '' : (resultados.length ? vis + ' na tela' + (ocu ? ', ' + ocu + ' oculto' + (ocu > 1 ? 's' : '') : '') : 'nenhum');
      if (vis) proximo();
    }
    function proximo() {
      const vis = resultados.filter(x => !x.oculto);
      if (!vis.length) return;
      posicao = (posicao + 1) % vis.length;
      emTodosOsFrames(api => api.marcarAtual(-1));
      vis[posicao].api.focar(vis[posicao].i);
      const ocu = resultados.length - vis.length;
      cont.textContent = (posicao + 1) + '/' + vis.length + (ocu ? ' (+' + ocu + ' oculto' + (ocu > 1 ? 's' : '') + ')' : '');
    }
    busca.addEventListener('input', () => { clearTimeout(timerBusca); timerBusca = setTimeout(executarBusca, 150); });
    busca.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); proximo(); } });
    cont.addEventListener('click', () => {
      if (!resultados.length) return;
      mostrarTexto('Campos encontrados: "' + busca.value + '"', resultados.map(x =>
        x.nome + (x.rotulo ? ' - ' + x.rotulo : '') + (x.oculto ? '   [oculto: pode estar em outra aba]' : '')).join('\n'));
    });

    // ---------- camadas (raio-x e destaques da busca) ----------
    let quadroCamadas = 0;
    function agendarCamadas() { if (!quadroCamadas) quadroCamadas = requestAnimationFrame(desenharCamadas); }

    function ancoraRaiox(c) {
      if (c.origem === 'formulário') {
        const lb = c.el.querySelector('label');
        const rl = lb && lb.getBoundingClientRect();
        if (rl && rl.width) return { x: rl.right + 4, y: rl.top + Math.max(0, (rl.height - 14) / 2), r: rl };
        const re = c.el.getBoundingClientRect();
        return { x: re.left, y: re.top - 14, r: re };
      }
      const rh = c.el.getBoundingClientRect();
      const tx = c.el.querySelector('.ag-header-cell-text'), rt = tx && tx.getBoundingClientRect();
      if (rt && rt.width && rt.right + 70 <= rh.right) return { x: rt.right + 4, y: rt.top + (rt.height - 14) / 2, r: rh };
      return { x: rh.left + 2, y: rh.bottom - 15, r: rh };
    }

    function desenharCamadas() {
      quadroCamadas = 0;
      camada.textContent = '';
      const clip = new Map();
      if (cfg.raiox) {
        let total = 0;
        for (const c of camposDaTela()) {
          if (total >= 400) break;
          const a = ancoraRaiox(c);
          if (!visivel(a.r) || !naoCortado(c.el, a.r.left + 2, a.r.top + a.r.height / 2, clip)) continue;
          const r = infoEmCache(c);
          const e = el('span', 'rx' + (r.relacao ? ' lig' : '') + (r.calculado ? ' calc' : ''), r.coluna || r.campo);
          const completo = nomeCompleto(r);
          e.title = completo + (r.rotulo ? ' - ' + r.rotulo : '') + (r.relacao ? ' (ligação ' + r.ligacao + ')' : '') +
            (r.calculado ? ' (calculado)' : '') + '\nClique para copiar.';
          e.style.left = Math.max(0, Math.min(a.x, window.innerWidth - 60)) + 'px';
          e.style.top = Math.max(0, a.y) + 'px';
          e.addEventListener('click', ev => {
            ev.preventDefault();
            copiar(completo, ok => { if (ok) { e.classList.add('cp'); setTimeout(() => e.classList.remove('cp'), 700); } });
          });
          camada.appendChild(e);
          total++;
        }
      }
      estado.busca.forEach((it, i) => {
        const b = it.el.getBoundingClientRect();
        if (!visivel(b)) return;
        const d = el('div', 'achado' + (i === estado.atual ? ' atual' : ''));
        Object.assign(d.style, { left: b.left - 2 + 'px', top: b.top - 2 + 'px', width: b.width + 4 + 'px', height: b.height + 4 + 'px' });
        camada.appendChild(d);
      });
    }

    const observador = new MutationObserver(muts => {
      if (!cfg.raiox && !estado.busca.length) return;
      for (const m of muts) if (!host.contains(m.target)) { agendarCamadas(); return; }
    });
    if (document.body) observador.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    const relogio = setInterval(() => { if (cfg.raiox || estado.busca.length) agendarCamadas(); }, 1500);
    const aoRolar = () => agendarCamadas();
    window.addEventListener('scroll', aoRolar, true);
    window.addEventListener('resize', aoRolar);

    // ---------- mira (passar o mouse e clicar) ----------
    let pendente = null, quadro = 0;
    // Cliques na barra, nas etiquetas e no painel seguem normais; o resto é inspeção.
    const dentroDaUI = e => {
      const p = e.composedPath();
      return p.includes(host) || (painel && p.includes(painel.host));
    };
    const naBarra = e => e.composedPath().includes(barra);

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
      if (dentroDaUI(e)) {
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
      if (dentroDaUI(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const clicar = e => {
      if (dentroDaUI(e)) return;
      bloquear(e);
      // A inspeção continua ligada: clicar em outro campo troca o painel.
      const path = soElementos(e.composedPath());
      const x = e.clientX, y = e.clientY;
      fecharPaineisTodos();
      caixa.style.display = 'none';
      dica.style.display = 'none';
      // Durante o clique, a caixa de marcação já aparece trocada; o navegador só desfaz
      // (por causa do preventDefault) depois do evento. Ler o valor depois disso.
      setTimeout(() => {
        const r = resolver(path);
        if (r.campo) mostrarPainel(r, path, x, y);
      }, 0);
    };
    // Esc: limpa a busca (se estiver nela), depois fecha o painel, depois desliga.
    const tecla = e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (naBarra(e) && busca.value) { busca.value = ''; executarBusca(); return; }
      if (temPainelAberto()) fecharPaineisTodos();
      else desligarTodos();
    };

    const eventos = [
      ['mousemove', mover], ['click', clicar], ['mousedown', bloquear], ['mouseup', bloquear],
      ['pointerdown', bloquear], ['pointerup', bloquear], ['dblclick', bloquear], ['keydown', tecla]
    ];
    eventos.forEach(([n, f]) => window.addEventListener(n, f, true));

    mira = {
      sincronizar() { sincronizar(); agendarCamadas(); },
      barra(v) {
        if (!v && root.activeElement === busca) return; // não some enquanto você digita
        mostrarBarra(v);
        if (!v) delete barra.dataset.unica;
      },
      buscar(q) {
        const n = normalizar(q || '');
        estado.busca = [];
        estado.atual = -1;
        if (n) {
          for (const c of camposDaTela()) {
            const r = infoEmCache(c);
            const alvo = [r.rotulo, r.campo, r.coluna, nomeCompleto(r)].filter(Boolean).map(normalizar).join(' | ');
            if (alvo.includes(n)) estado.busca.push({ el: c.el, r, oculto: !visivel(c.el.getBoundingClientRect()) && !c.el.offsetParent });
          }
        }
        agendarCamadas();
        return estado.busca.map(it => ({ oculto: it.oculto, nome: nomeCompleto(it.r), rotulo: it.r.rotulo }));
      },
      focar(i) {
        const it = estado.busca[i];
        if (!it) return;
        estado.atual = i;
        it.el.scrollIntoView({ block: 'center', inline: 'nearest' });
        agendarCamadas();
      },
      marcarAtual(i) { estado.atual = i; agendarCamadas(); },
      parar() {
        eventos.forEach(([n, f]) => window.removeEventListener(n, f, true));
        window.removeEventListener('scroll', aoRolar, true);
        window.removeEventListener('resize', aoRolar);
        observador.disconnect();
        clearInterval(relogio);
        clearTimeout(timerBusca);
        if (quadro) cancelAnimationFrame(quadro);
        if (quadroCamadas) cancelAnimationFrame(quadroCamadas);
        host.remove();
        cursor.remove();
        mira = null;
      }
    };
  }

  // =====================================================================
  // Painéis
  // =====================================================================
  const CSS_PAINEL = [
    ':host{all:initial}',
    '.p{position:fixed;z-index:2147483645;min-width:300px;max-width:460px;background:#fff;color:#1f2933;',
    'font:13px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;border:1px solid #d0d7de;border-radius:8px;',
    'box-shadow:0 8px 24px rgba(0,0,0,.18);overflow:hidden}',
    '.p.largo{max-width:min(760px,94vw);width:min(760px,94vw)}',
    '.h{display:flex;align-items:center;justify-content:space-between;background:#2e7d32;color:#fff;padding:7px 10px;font-weight:600}',
    '.x{all:unset;cursor:pointer;font-size:16px;line-height:1;padding:0 4px;color:#fff}',
    '.b{padding:10px 12px;max-height:70vh;overflow:auto}',
    '.big{font:600 15px/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#0b3d0e;word-break:break-all;margin-bottom:6px}',
    'table{border-collapse:collapse;width:100%}',
    'td{padding:2px 0;vertical-align:top}',
    'td.k{color:#57606a;white-space:nowrap;padding-right:10px}',
    'td.v{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;word-break:break-all}',
    'td.v small{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#57606a}',
    '.av{margin-top:8px;padding:6px 8px;background:#fff8e1;border:1px solid #ffe08a;border-radius:6px;color:#6b4e00;font-size:12px}',
    '.av div+div{margin-top:3px}',
    '.info{margin-top:8px;padding:5px 8px;background:#e3f2fd;border:1px solid #bbdefb;border-radius:6px;color:#0d47a1;font-size:12px}',
    '.f{display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px;border-top:1px solid #eaeef2;background:#f6f8fa}',
    '.bt{all:unset;cursor:pointer;padding:4px 9px;border:1px solid #c9d1d9;border-radius:6px;background:#fff;font-size:12px;color:#1f2933}',
    '.bt:hover{border-color:#2e7d32;color:#2e7d32}',
    '.bt.rede{border-color:#90caf9;color:#0d47a1}',
    '.ok{color:#2e7d32;font-size:12px;align-self:center;word-break:break-all}',
    '.dc{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 12px;font-size:11px;color:#57606a;background:#f6f8fa;border-top:1px solid #eaeef2}',
    '.sair{all:unset;cursor:pointer;white-space:nowrap;padding:2px 8px;border:1px solid #e0b4b4;border-radius:5px;background:#fff;color:#b71c1c;font-size:11px}',
    '.sair:hover{background:#ffebee}',
    'tr.vb td{padding-top:4px;padding-bottom:4px}',
    'tr.vb td.v{color:#0b3d0e;font-weight:700}',
    '.opt{margin-top:10px}',
    '.opt-t{font-weight:600;margin-bottom:4px}',
    '.opt-t small{font-weight:400;color:#57606a}',
    '.opt-l{max-height:200px;overflow:auto;border:1px solid #eaeef2;border-radius:6px}',
    '.opt-l td{padding:3px 8px;border-bottom:1px solid #f0f2f4}',
    '.opt-l tr:last-child td{border-bottom:0}',
    '.opt-l tr.atual td{background:#e8f5e9}',
    '.opt-l tr.cab td{font-size:11px;color:#57606a;background:#f6f8fa;font-weight:600}',
    '.opt-l td.cv{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;color:#0b3d0e;font-weight:600}',
    'pre{margin:0;padding:10px;background:#f6f8fa;border:1px solid #eaeef2;border-radius:6px;',
    'font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre;overflow:auto;max-height:60vh;user-select:text;cursor:text}'
  ].join('');

  function fecharPainel() {
    if (painel) painel.fechar();
  }

  // Estrutura comum: cabeçalho, corpo, rodapé com botões; fecha com Esc, × ou clique fora.
  function abrirPainel(titulo, largo) {
    fecharPainel();
    const { host, root } = criarHost('inspetor-snk-painel', CSS_PAINEL);
    const p = el('div', 'p' + (largo ? ' largo' : ''));
    root.appendChild(p);
    const h = el('div', 'h');
    h.appendChild(el('span', null, titulo));
    const x0 = el('button', 'x', '×');
    x0.title = 'Fechar (Esc)';
    x0.addEventListener('click', fecharPainel);
    h.appendChild(x0);
    const b = el('div', 'b'), f = el('div', 'f'), ok = el('span', 'ok');
    p.append(h, b, f);

    const botao = (rotulo, valor, cls) => {
      if (!valor) return null;
      const bt = el('button', 'bt' + (cls ? ' ' + cls : ''), rotulo);
      bt.addEventListener('click', () => {
        const v = typeof valor === 'function' ? valor() : valor;
        if (v) copiar(v, s => { ok.textContent = s ? 'Copiado.' : 'Não foi possível copiar.'; });
      });
      f.appendChild(bt);
      return bt;
    };
    const acao = (rotulo, fn, cls) => {
      const bt = el('button', 'bt' + (cls ? ' ' + cls : ''), rotulo);
      bt.addEventListener('click', fn);
      f.appendChild(bt);
      return bt;
    };

    const esc = e => { if (e.key === 'Escape') fecharPainel(); };
    const fora = e => { if (!e.composedPath().includes(host)) fecharPainel(); };
    document.addEventListener('keydown', esc, true);
    setTimeout(() => document.addEventListener('mousedown', fora, true), 0);

    const reg = {
      host, p, b, f, ok, botao, acao,
      posicionar(x, y) {
        const w = p.offsetWidth, ht = p.offsetHeight;
        p.style.left = Math.max(8, Math.min(x + 8, window.innerWidth - w - 8)) + 'px';
        p.style.top = Math.max(8, Math.min(y + 8, window.innerHeight - ht - 8)) + 'px';
      },
      rodape() {
        f.appendChild(ok);
        const dc = el('div', 'dc');
        dc.appendChild(el('span', null, mira ? 'Clique em outro campo para trocar. Esc fecha o painel.' : 'Esc fecha o painel.'));
        if (mira) {
          const sair = el('button', 'sair', 'Desligar inspeção');
          sair.addEventListener('click', () => desligarTodos());
          dc.appendChild(sair);
        }
        p.appendChild(dc);
      },
      fechar() {
        document.removeEventListener('keydown', esc, true);
        document.removeEventListener('mousedown', fora, true);
        host.remove();
        if (painel === reg) painel = null;
      }
    };
    painel = reg;
    return reg;
  }

  // Painel de texto (SELECT gerado, objetos do banco, lista de busca).
  function mostrarTexto(titulo, texto) {
    const pn = abrirPainel(titulo, true);
    const pre = el('pre', null, texto);
    pn.b.appendChild(pre);
    pn.botao('Copiar', texto);
    pn.rodape();
    pn.p.style.left = Math.max(8, (window.innerWidth - pn.p.offsetWidth) / 2) + 'px';
    pn.p.style.top = '52px';
  }

  function mostrarPainel(r, path, x, y) {
    const pn = abrirPainel(r.campo ? 'Campo do Sankhya' : 'Tela do Sankhya', false);
    pn.r = r;
    const redesenhar = () => { if (painel && painel.r === r) mostrarPainel(r, path, x, y); };

    // Buscas assíncronas: WHERE do registro e, com a chave ligada, o dicionário.
    if (r.where === undefined && r.origem === 'formulário' && r.ds && r.tabela) {
      r.where = null;
      whereDoRegistro(r).then(w => { if (!r.where) { r.where = w; redesenhar(); } });
    }
    if (cfg.dicionario && !r.dic && r.campo) {
      r.dic = { consultando: true, erros: [] };
      complementar(r).then(redesenhar);
    }

    const b = pn.b;
    b.appendChild(el('div', 'big', r.campo ? nomeCompleto(r) : (r.instancia || 'Não identificado')));
    const t = el('table');
    b.appendChild(t);
    const linha = (k, v, nota) => {
      if (v == null || v === '') return null;
      const tr = el('tr'), td = el('td', 'v', String(v));
      if (nota) td.append(' ', el('small', null, nota));
      tr.append(el('td', 'k', k), td);
      t.appendChild(tr);
      return tr;
    };
    linha('Descrição', r.rotulo);
    if (r.descricaoDicionario && r.descricaoDicionario !== r.rotulo) linha('No dicionário', r.descricaoDicionario);
    linha('Tabela', r.tabela);
    linha('Coluna', r.coluna);
    if (r.campo && r.campo !== r.coluna) linha('Campo na tela', r.campo);
    linha('Tipo', r.tipo ? (TIPOS[r.tipo] ? r.tipo + ' - ' + TIPOS[r.tipo] : r.tipo) : null);
    if (r.valor) {
      const tr = linha('Valor no banco', textoValor(r.valor));
      tr.className = 'vb';
      tr.title = 'Lido de: ' + r.valor.fonte;
    }
    linha('Referência', r.referencia);
    linha('Ligação', r.ligacao);
    if (r.campoLigacao) linha('Pelo campo', (r.tabelaLigacao ? r.tabelaLigacao + '.' : '') + r.campoLigacao);
    linha('Instância', r.instancia ? r.instancia + (r.descricaoInstancia && r.descricaoInstancia !== r.instancia ? ' (' + r.descricaoInstancia + ')' : '') : null);
    if (r.adicional) linha('Campo adicional', 'Sim');
    if (r.where && r.where.partes) linha('Registro aberto', textoWhere(r.where, r.tabela).replace(/\n  AND /g, ' AND '), '(' + r.where.fonte + ')');
    linha('Tela (resourceID)', r.resourceID);
    linha('Achado por', r.origem);

    if (r.opcoes.length) {
      const box = el('div', 'opt');
      const tt = el('div', 'opt-t', 'Opções (' + r.opcoes.length + ') ');
      tt.appendChild(el('small', null, r.fonteOpcoes === 'TDDOPC' ? 'do dicionário (TDDOPC)' : 'da tela'));
      box.appendChild(tt);
      const wrap = el('div', 'opt-l'), to = el('table'), cab = el('tr', 'cab');
      cab.append(el('td', null, 'Valor no banco'), el('td', null, 'Opção'));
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
    if (r.dic && r.dic.erros) r.dic.erros.forEach(e => avisos.push(e));
    if (avisos.length) {
      const av = el('div', 'av');
      avisos.forEach(a => av.appendChild(el('div', null, a)));
      b.appendChild(av);
    }
    if (r.dic && r.dic.consultando) b.appendChild(el('div', 'info', 'Consultando o dicionário de dados...'));

    const botao = pn.botao;
    if (r.tabela && r.coluna) botao('Copiar TABELA.CAMPO', r.tabela + '.' + r.coluna);
    botao('Copiar tabela', r.tabela);
    botao('Copiar campo', r.coluna);
    if (!r.campo) botao('Copiar instância', r.instancia);
    if (r.valor) {
      botao('Copiar valor', r.valor.valor);
      botao('Copiar condição', nomeCompleto(r) + " = '" + r.valor.valor.replace(/'/g, "''") + "'");
    }
    if (r.where && r.where.partes) botao('Copiar WHERE do registro', 'WHERE ' + textoWhere(r.where, r.tabela));
    if (r.opcoes.length) {
      botao('Copiar opções', r.opcoes.map(o => (o.valor || '?') + ' = ' + o.opcao).join('\n'));
      const q = s => "'" + String(s).replace(/'/g, "''") + "'";
      botao('Copiar CASE', 'CASE ' + nomeCompleto(r) + '\n' +
        r.opcoes.filter(o => o.valor).map(o => '  WHEN ' + q(o.valor) + ' THEN ' + q(o.opcao)).join('\n') + '\nEND');
    }
    if (cfg.dicionario && r.tabela) {
      const tab = r.tabela;
      const bt = pn.acao('Triggers e dependências', () => {
        bt.textContent = 'Consultando...';
        dic.objetos(tab).then(o => mostrarTexto('Objetos do banco - ' + tab + ' (' + o.banco + ')', textoObjetos(tab, o)),
          e => mostrarTexto('Objetos do banco - ' + tab, 'Erro: ' + (e && e.message ? e.message : e)));
      }, 'rede');
      bt.title = 'Consulta o catálogo do banco (só SELECT)';
    }
    if (!r.tabela) botao('Copiar diagnóstico', JSON.stringify(diagnostico(path), null, 1));
    if (r.metadados && (r.opcoes.length || (r.where && r.where.erro))) botao('Copiar metadados', resumoMetadados(r.metadados));
    pn.rodape();
    pn.posicionar(x, y);
  }

  function textoObjetos(tab, o) {
    const l = ['Triggers de ' + tab + ' (' + o.triggers.length + '):'];
    if (!o.triggers.length) l.push('  (nenhuma)');
    o.triggers.forEach(t => l.push('  ' + t.nome + ' - ' + (t.momento || '') + ' ' + (t.evento || '') +
      (t.ativo ? '' : ' [desativada]') + (t.valido ? '' : ' [inválida]')));
    l.push('', 'Objetos que dependem de ' + tab + ' (' + o.dependentes.length + '):');
    if (!o.dependentes.length) l.push('  (nenhum)');
    o.dependentes.forEach(d => l.push('  ' + d.tipo + ' ' + d.nome + (d.valido ? '' : ' [inválido]')));
    return l.join('\n');
  }

  // =====================================================================
  // Entrada chamada pelo background e API entre frames
  // =====================================================================
  const ehTelaSankhya = () => !!angularDaPagina() || !!document.querySelector('sk-form-item, [col-id]');

  function ligar() {
    if (!ehTelaSankhya()) return false;
    ligarMira();
    return true;
  }

  function desligar() {
    if (mira) mira.parar();
    fecharPainel();
    cfg.raiox = false; // o raio-x desliga junto; o Dicionário fica como está até recarregar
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
    config: c => {
      if ('dicionario' in c) cfg.dicionario = !!c.dicionario;
      if ('raiox' in c) cfg.raiox = !!c.raiox;
      if (mira) mira.sincronizar();
    },
    // Cada frame calcula o WHERE com o seu próprio documento e dataset.
    campos: () => camposDaTela().map(c => { const r = infoCampo(c, null); r.calcularWhere = () => whereDoRegistro(r); return r; }),
    buscar: q => (mira ? mira.buscar(q) : []),
    focar: i => { if (mira) mira.focar(i); },
    marcarAtual: i => { if (mira) mira.marcarAtual(i); },
    parar: desligar,
    // Para testar pelo DevTools: __inspetorSnk.resolver($0)
    resolver: alvo => resolver(caminhoDe(alvo))
  };
})();
