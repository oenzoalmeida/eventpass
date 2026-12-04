# Segurança

- **Sem execução arbitrária.** Os tipos de tarefa são uma lista fechada; o payload é validado por schema zod no enfileiramento e de novo no worker. Não há `eval`, shell nem carregamento de código enviado pelo usuário.
- **Autenticação.** Sessão por cookie `sf_session` (HttpOnly, SameSite) com expiração; senhas com hash. Chaves de API guardadas apenas como hash e revogáveis.
- **Autorização.** RBAC com quatro papéis, aplicado nas rotas. Testes: `papéis: leitor só lê; operador não gerencia usuários` e `chave de API autentica, respeita o papel e revogação derruba o acesso`.
- **Isolamento por organização.** Toda consulta filtra por `org_id`. O teste `uma organização não enxerga as tarefas da outra` cobre leitura, logs e cancelamento. Ele encontrou um defeito real (logs de tarefa alheia respondiam 200 vazio); corrigido para 404.
- **Cabeçalhos e limites.** Helmet/CSP; login limitado a 10 tentativas por 15 min; limite global por IP (padrão 1200/min, `RATE_LIMIT_PER_MINUTE`); criação de tarefas limitada por principal (padrão 300/min, `TASK_CREATE_PER_MINUTE`); corpo da requisição de no máximo 64 KB (413); no máximo 10.000 tarefas em fila por organização (`ORG_MAX_QUEUED_TASKS`, resposta 429 `queue_limit_reached`); no máximo 50 chaves de API ativas por organização; iterações e esperas máximas por tipo de tarefa validadas por schema. Testes: `API: corpo grande e tipo desconhecido são rejeitados` e `limite de tarefas em fila por organização`.
- **Senhas.** scrypt (N=2^17) com sal, comparação em tempo constante e hash fictício quando o usuário não existe (igualando o tempo de resposta). Sessões e chaves de API ficam como sha256.
- **Dependências.** O devDependency raiz `netlify-cli` (resíduo do EventPass) foi removido: o `npm audit` caiu de 21 vulnerabilidades (1 crítica, 3 altas) para 1 moderada.
- **Visitante não executa comandos.** Os testes enviam `shell`, `exec`, `demo.shell` e `node` como tipo (400) e campos extras como `command` em tipos válidos (descartados, nunca executados).
- **Segredos.** Nenhuma credencial no repositório. O `docker-compose.yml` traz senha de desenvolvimento local descartável; não use em produção.
- **Dados de demonstração** são rotulados como fictícios e ficam em organização marcada `is_demo`.

Limites: sem MFA, sem rotação automática de chaves, sem auditoria externa de segurança.

## Vulnerabilidade residual (npm audit): 1 moderada

- **Pacote afetado:** `glob` 13.0.7 (faixa vulnerável 13.0.5 a 14.0.5), dependência transitiva de `@fastify/static` 10.1.7, usada para servir o painel compilado. Aviso: GHSA-qxr8-q827-836c (padrões `ignore` sem o limite `braceExpandMax`, possível consumo excessivo de CPU/memória).
- **Por que não é explorável aqui:** o aviso exige que um atacante controle os padrões `ignore` passados ao `glob`. O SyncFlow não passa entrada de usuário a `glob`; `@fastify/static` usa o diretório fixo do build (`WEB_DIST`) no início do processo. Nenhum caminho de requisição chega ao `glob`. Classificação: risco baixo na prática, severidade moderada no aviso.
- **Correção segura possível:** `glob` 14.0.6 ou posterior corrige o problema. Tentativas desta auditoria: (1) forçar `glob` ^14.0.6 e ^15 com `overrides` do npm não resolveu a árvore (o npm manteve o 13.0.7 como inválido e, ao regenerar o lockfile, falhou com erro interno do npm); revertido, sem alterar o lockfile entregue. (2) O caminho limpo é atualizar `@fastify/static` para 11.x (depende de `glob` ^14), que é uma troca de versão principal. Não foi feita nesta etapa porque o pedido foi não ampliar o escopo e porque a troca precisa de teste próprio do servidor de arquivos estáticos (`static.test.ts`). O que já foi feito: removido o `netlify-cli` e fixado `minimatch` ^11.0.10 sob `glob`, o que eliminou a outra moderada.
- **Sugestão:** atualizar `@fastify/static` para 11.x em PR separado, com o teste de estáticos e `npm audit` como critério.
