# Inspetor de Campos (Sankhya)

Extensão para Chrome/Edge que mostra a **tabela e a coluna** dos campos das telas HTML5 do Sankhya OM,
gera o **SELECT da tela**, mostra o **raio-x** com o nome físico de todos os campos e **busca** campos na tela.
Funciona em qualquer base Sankhya, sem configurar domínio.

## Como usar

- **Ícone da extensão** ou **Alt+Shift+I**: liga ou desliga o modo inspeção. Passe o mouse sobre um campo ou uma coluna
  para ver `TABELA.COLUNA` e clique para abrir o painel. A inspeção **continua ligada**: clique em outro campo
  e o painel troca. Clicar fora de um campo só fecha o painel.
- **Clique direito → "Inspecionar campo (Sankhya)"**: liga o modo inspeção e, a partir da segunda vez na aba,
  já abre o painel do campo clicado. Na primeira vez, ou depois de recarregar a página, ele só liga a inspeção;
  é só clicar no campo.
- **Desligar**: botão **Desligar** na barra verde do topo, **Desligar inspeção** no painel, o ícone, Alt+Shift+I
  ou Esc (o primeiro Esc fecha o painel; o segundo desliga).
  Enquanto a inspeção está ligada, os cliques não chegam ao Sankhya. Para voltar a usar a tela, desligue.

### A barra de ferramentas

Com a inspeção ligada, a barra verde no topo da tela tem:

| | |
|---|---|
| **Buscar campo** | Procura por descrição, nome do campo ou `TABELA.COLUNA` (ex.: "cooperado", `AD_`, `TGFPAR.ATIVO`). Os campos encontrados ficam destacados; **Enter** vai para o próximo e rola a tela até ele. Campos escondidos (em outra aba, por exemplo) aparecem como "oculto". Clique na contagem para ver a lista. |
| **Raio-x** | Coloca uma etiqueta com o nome físico sobre todos os campos e colunas. Verde = campo da tabela, azul = campo de ligação, cinza = calculado. Clique na etiqueta para copiar `TABELA.COLUNA`. |
| **Gerar SELECT** | Monta um SELECT com os campos da tela: descrições e opções como comentário, campos de ligação viram `LEFT JOIN`, o WHERE do registro aberto vem comentado e os campos calculados ficam listados à parte. |
| **Dicionário** | Desligado por padrão. Veja abaixo. |

Exemplo de SELECT gerado:

```sql
-- Parceiro (Parceiros)
SELECT
  PAR.CODPARC,      -- Código
  PAR.ATIVO,        -- Ativo [N=Não, S=Sim]
  CUS.DESCRCENCUS   -- Descrição (Centro de Resultado)
FROM TGFPAR PAR
LEFT JOIN TSICUS CUS ON CUS.CODCENCUS = PAR.AD_CODCENCUS  -- CentroResultado
-- WHERE PAR.CODPARC = 123   -- registro aberto (metadados da tela)
-- Calculados na tela (não existem no banco): VLRCALC (Valor calculado)
```

Confira o SELECT antes de usar: ele é montado a partir do que a tela informa. Quando falta a coluna de uma
ligação, a linha do JOIN vem marcada com "conferir".

### O painel do campo

Mostra descrição, tabela, coluna, tipo, referência (FK), campo de ligação, instância, resourceID e lista de opções.
Botões para copiar `TABELA.CAMPO`, o valor, a condição (`TGFPAR.ATIVO = 'N'`), um `CASE` com as opções
e o **WHERE do registro** aberto (`WHERE TGFPAR.CODPARC = 123`).

- **Valor no banco**: em campos de lista e caixas de marcação, mostra o valor gravado (a tela mostra "Não" → `'N'`)
  e destaca a opção na lista. Caixa marcada vale `S`; desmarcada, `N`. Na grade, vale a linha clicada.
- **Opções**: duas colunas, **Valor no banco** e **Opção**. Quando a tela traz só o rótulo (`["Não", "Sim"]`),
  o `S`/`N` é deduzido (passe o mouse sobre o código). Com o Dicionário ligado, as opções vêm do TDDOPC.
- **WHERE do registro**: precisa da chave primária. A extensão procura nos metadados da tela; se não achar,
  avisa e, com o Dicionário ligado, consulta o catálogo do banco.
- **Copiar metadados**: copia a estrutura que o Sankhya mandou para o campo (sem dados do registro), útil para
  investigar quando algo não aparece certo.

### Dicionário (opcional)

A caixa **Dicionário** na barra liga consultas ao banco pelo serviço `DbExplorerSP.executeQuery` do próprio Sankhya,
com a sua sessão e as suas permissões. Com ela ligada:

- descrição, tipo e indicação de calculado/adicional vêm do **TDDCAM**; as opções, do **TDDOPC**;
- a tabela de uma instância vem do **TDDINS**, quando a tela não informa;
- a chave primária, para o WHERE do registro, vem do catálogo (`USER_CONSTRAINTS` no Oracle,
  `INFORMATION_SCHEMA` no SQL Server);
- o painel ganha **Triggers e dependências**: triggers da tabela e objetos que dependem dela.

As consultas são SELECT fixos no código, e os nomes de tabela e coluna são validados antes de entrar no SQL.
Precisa de acesso ao DbExplorer. A chave **desliga sozinha** ao recarregar a página.

## Segurança: o que ela pode e o que não pode fazer

| | |
|---|---|
| **Permissões** | `activeTab`, `scripting`, `contextMenus`. **Nenhuma** permissão de site (`host_permissions`). |
| **Quando roda** | Só quando você clica no ícone, usa o atalho ou o menu. Antes disso não há código da extensão na página. O Chrome libera apenas a aba atual, naquele momento. |
| **Rede** | Por padrão, nenhuma requisição: lê só o que a tela já carregou na memória (metadados do AngularJS). Só com a caixa **Dicionário** ligada faz SELECT fixos no próprio servidor do Sankhya. Nada vai para outro servidor. |
| **Gravação** | Não grava nada: nem no Sankhya, nem em `chrome.storage`. |
| **Tela** | Painéis montados com `textContent`, nunca com `innerHTML`, dentro de Shadow DOM. |

Por não ter permissão de site, o Chrome **não** mostra o aviso "ler e alterar dados em todos os sites" na instalação.

Para auditar, são três arquivos: `manifest.json`, `background.js` (cerca de 60 linhas) e `inspetor.js`.
Todo acesso à rede está numa única função, `consultar`, no bloco "Dicionário de dados" do `inspetor.js`. Conferência rápida:

```powershell
Select-String -Path .\*.js -Pattern 'fetch\(|XMLHttpRequest|innerHTML|sendBeacon|WebSocket|eval\('
```

Os únicos resultados devem ser o `fetch(` da função `consultar` e o comentário do topo do `inspetor.js` que cita `innerHTML`.

## Instalação

1. Copie esta pasta para um lugar fixo (ex.: `Documentos\Inspetor Sankhya`). O navegador lê a extensão dela.
2. Abra `chrome://extensions` (no Edge: `edge://extensions`) e ligue o **Modo do desenvolvedor**.
3. Clique em **Carregar sem compactação** e escolha a pasta que tem o `manifest.json`.
4. Fixe o ícone pelo quebra-cabeça da barra. Para mudar o atalho, use `chrome://extensions/shortcuts`.

Para atualizar: copie os arquivos novos para a mesma pasta, clique em ↻ no card da extensão e dê F5 no Sankhya.

## Como funciona

1. Do elemento sob o mouse, ela sobe pela árvore do DOM procurando:
   - um `<sk-form-item>` (formulário): o nome do campo está em `scope.properties.fieldName`;
   - um atributo `col-id` (grade ag-grid): é o próprio nome do campo;
   - atributos como `sk-field-name`/`field-name` em outras telas.
2. Pelos escopos do AngularJS (`angular.element(el).scope()`), acha o dataset da tela (o objeto com `getEntityName()`).
3. `dataset.getFieldMetadata(campo)` devolve `tableName`, `id`, `description`, tipo, FK e opções.

Raio-x, busca e SELECT percorrem todos os `<sk-form-item>` e cabeçalhos de grade da tela (em todos os frames da aba)
e aplicam o mesmo processo a cada um.

## Limitações

- Usa estruturas internas do Sankhya (`sk-form-item`, `getFieldMetadata`), que não são documentadas.
  Uma atualização do Sankhya pode mudar isso.
- A chave primária pelos metadados da tela depende de nomes que variam entre versões; sem ela, o WHERE do registro
  só sai com o Dicionário ligado.
- Campos de abas que a tela ainda não montou não aparecem na busca nem no SELECT.
- Não funciona em telas Flex/SWF. Frames de outra origem dentro da aba não são inspecionados.

## Teste sem Sankhya

A pasta `teste/` fica fora do repositório (`.gitignore`). Nela, `simulacao.html` imita uma tela
(AngularJS falso, `sk-form-item`, ag-grid e um servidor falso do DbExplorer). Sirva a pasta e abra a página:

```powershell
python -m http.server 8765 --bind 127.0.0.1
```

Depois abra `http://localhost:8765/teste/simulacao.html` e clique em **Ligar modo inspeção**.
No console, `__inspetorSnk.resolver($0)` mostra o resultado para o elemento selecionado no DevTools.
