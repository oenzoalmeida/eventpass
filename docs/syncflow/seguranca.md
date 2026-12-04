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

## Vulnerabilidade residual (npm audit): resolvida

- **Antes:** 1 moderada, `glob` 13.0.7 (GHSA-qxr8-q827-836c, padrões `ignore` sem limite de expansão de chaves), transitiva de `@fastify/static` 10.1.7. Não era alcançável: o `glob` só recebia o diretório fixo do build.
- **Correção aplicada (compatível, sem `overrides`):** `@fastify/static` 10.1.7 para 11.0.0, que depende de `glob` ^14 (instalado 14.0.7, fora da faixa vulnerável 13.0.5 a 14.0.5). Os `overrides` anteriores do `package.json` foram removidos.
- **Verificação:** `npm audit` e `npm audit --omit=dev` com 0 vulnerabilidades; `static.test.ts` (arquivos estáticos, fallback da SPA, cabeçalhos), build, typecheck, lint, prettier, 4 testes da API, 10 do painel e 20 de Postgres passaram; o servidor de produção serve `index.html`, os assets e as rotas da SPA com 200.
- **Histórico:** uma tentativa anterior de forçar `glob` por `overrides` do npm falhou e foi revertida; a atualização do `@fastify/static` é o caminho sem forçar nada.
