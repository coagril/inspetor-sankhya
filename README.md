# Inspetor de Campos (Sankhya)

Extensão para Chrome/Edge que mostra a **tabela e a coluna** de um campo das telas HTML5 do Sankhya OM.
Funciona em qualquer base Sankhya, sem configurar domínio.

## Como usar

- **Ícone da extensão** ou **Alt+Shift+I**: liga ou desliga o modo inspeção. Passe o mouse sobre um campo ou uma coluna
  para ver `TABELA.COLUNA` e clique para abrir o painel. A inspeção **continua ligada**: clique em outro campo
  e o painel troca. Clicar fora de um campo só fecha o painel.
- **Clique direito → "Inspecionar campo (Sankhya)"**: liga o modo inspeção e, a partir da segunda vez na aba,
  já abre o painel do campo clicado. Na primeira vez, ou depois de recarregar a página, ele só liga a inspeção;
  é só clicar no campo.
- **Desligar a inspeção**: botão **Desligar** na barra verde do topo da tela, botão **Desligar inspeção** no painel,
  o ícone da extensão, Alt+Shift+I ou Esc (o primeiro Esc fecha o painel; o segundo desliga).
  Enquanto a inspeção está ligada, os cliques não chegam ao Sankhya. Para voltar a usar a tela, desligue.

O painel mostra a descrição, o tipo, a referência (FK), o campo de ligação, a instância, o resourceID e a lista de opções.
Tem botões para copiar `TABELA.CAMPO` e um `CASE` pronto para SQL.

**Valor no banco**: em campos de lista e caixas de marcação, a dica e o painel mostram o valor gravado
(ex.: a tela mostra "Não" → `TGFPAR.ATIVO = 'N' (Não)`), e a opção atual fica destacada na lista.
O painel ganha **Copiar valor** e **Copiar WHERE** (`TGFPAR.ATIVO = 'N'`).
O valor vem do texto que a tela exibe, comparado com a lista de opções. Caixa marcada vale `S`; desmarcada, `N`.

A lista de opções mostra duas colunas: **Valor no banco** e **Opção**. Quando a tela traz só o rótulo
(caixas de marcação costumam vir como `["Não", "Sim"]`), o código `S`/`N` é deduzido; passe o mouse sobre o código para ver.
Se aparecer `?`, a tela não informou o código. Use **Copiar metadados** e veja o formato que o Sankhya mandou.
Na grade, vale a linha onde você clicou.

## Segurança: o que ela pode e o que não pode fazer

| | |
|---|---|
| **Permissões** | `activeTab`, `scripting`, `contextMenus`. **Nenhuma** permissão de site (`host_permissions`). |
| **Quando roda** | Só quando você clica no ícone, usa o atalho ou o menu. Antes disso não há código da extensão na página. O Chrome libera apenas a aba atual, naquele momento. |
| **Rede** | Nenhuma requisição: não há `fetch`, `XMLHttpRequest` nem chamada a serviço do Sankhya. Lê só o que a tela já carregou na memória (metadados do AngularJS). |
| **Gravação** | Não grava nada: nem no Sankhya, nem em `chrome.storage`. |
| **Tela** | O painel é montado com `textContent`, nunca com `innerHTML`, e fica num Shadow DOM. |

Por não ter permissão de site, o Chrome **não** mostra o aviso "ler e alterar dados em todos os sites" na instalação.

Para auditar, são três arquivos: `manifest.json`, `background.js` (cerca de 60 linhas) e `inspetor.js` (o resto).
Uma conferência rápida:

```powershell
Select-String -Path .\*.js -Pattern 'fetch|XMLHttpRequest|innerHTML|sendBeacon|WebSocket|eval\('
```

Os únicos resultados devem ser os comentários do topo do `inspetor.js`.

## Instalação

1. Copie esta pasta para um lugar fixo (ex.: `Documentos\Inspetor Sankhya`). O navegador lê a extensão dela.
2. Abra `chrome://extensions` (no Edge: `edge://extensions`) e ligue o **Modo do desenvolvedor**.
3. Clique em **Carregar sem compactação** e escolha a pasta que tem o `manifest.json`.
4. Fixe o ícone pelo quebra-cabeça da barra. Para mudar o atalho, use `chrome://extensions/shortcuts`.

Não precisa recarregar o Sankhya: a extensão só entra na página quando você aciona.

## Como funciona

1. Do elemento sob o mouse, ela sobe pela árvore do DOM procurando:
   - um `<sk-form-item>` (formulário): o nome do campo está em `scope.properties.fieldName`;
   - um atributo `col-id` (grade ag-grid): é o próprio nome do campo;
   - atributos como `sk-field-name`/`field-name` em outras telas.
2. Pelos escopos do AngularJS (`angular.element(el).scope()`), acha o dataset da tela (o objeto com `getEntityName()`).
3. `dataset.getFieldMetadata(campo)` devolve `tableName`, `id`, `description`, tipo, FK e opções.

## Limitações

- Usa estruturas internas do Sankhya (`sk-form-item`, `getFieldMetadata`), que não são documentadas.
  Uma atualização do Sankhya pode mudar isso.
- Quando a tela não expõe os metadados, o painel mostra o nome do campo e a instância, mas não confirma a tabela
  (esta versão não consulta o dicionário TDDCAM/TDDINS de propósito). Use **Copiar diagnóstico** para investigar.
- Não funciona em telas Flex/SWF.
- Frames de outra origem dentro da aba não são inspecionados.

## Teste sem Sankhya

`teste/simulacao.html` imita a estrutura de uma tela (AngularJS falso, `sk-form-item`, ag-grid).
Sirva a pasta e abra a página:

```powershell
python -m http.server 8765 --bind 127.0.0.1
```

Depois abra `http://localhost:8765/teste/simulacao.html` e clique em **Ligar modo inspeção**.
No console, `__inspetorSnk.resolver($0)` mostra o resultado para o elemento selecionado no DevTools.
