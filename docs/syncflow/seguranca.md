# Segurança

- **Sem execução arbitrária.** Os tipos de tarefa são uma lista fechada; o payload é validado por schema zod no enfileiramento e de novo no worker. Não há `eval`, shell nem carregamento de código enviado pelo usuário.
- **Autenticação.** Sessão por cookie `sf_session` (HttpOnly, SameSite) com expiração; senhas com hash. Chaves de API guardadas apenas como hash e revogáveis.
- **Autorização.** RBAC com quatro papéis, aplicado nas rotas. Testes: `papéis: leitor só lê; operador não gerencia usuários` e `chave de API autentica, respeita o papel e revogação derruba o acesso`.
- **Isolamento por organização.** Toda consulta filtra por `org_id`. O teste `uma organização não enxerga as tarefas da outra` cobre leitura, logs e cancelamento. Ele encontrou um defeito real (logs de tarefa alheia respondiam 200 vazio); corrigido para 404.
- **Cabeçalhos e limites.** Helmet/CSP; login limitado a 10 tentativas por 15 min; limite global por IP (padrão 1200/min, `RATE_LIMIT_PER_MINUTE`); criação de tarefas limitada por principal (padrão 300/min, `TASK_CREATE_PER_MINUTE`); corpo da requisição de no máximo 64 KB (413); no máximo 10.000 tarefas em fila por organização (`ORG_MAX_QUEUED_TASKS`, resposta 429 `queue_limit_reached`); no máximo 50 chaves de API ativas por organização; iterações e esperas máximas por tipo de tarefa validadas por schema. Testes: `API: corpo grande e tipo desconhecido são rejeitados` e `limite de tarefas em fila por organização`.
- **Senhas.** scrypt (N=2^17) com sal, comparação em tempo constante e hash de referência quando o usuário não existe (igualando o tempo de resposta). Sessões e chaves de API ficam como sha256.
- **Dependências.** `npm audit` sem vulnerabilidades conhecidas (ver a seção final).
- **Visitante não executa comandos.** Os testes enviam `shell`, `exec`, `demo.shell` e `node` como tipo (400) e campos extras como `command` em tipos válidos (descartados, nunca executados).
- **Segredos.** Nenhuma credencial no repositório. O `docker-compose.yml` traz senha de desenvolvimento local descartável; não use em produção.
- **Demonstração pública.** Com `DEMO_PUBLIC=true` a organização de demonstração (marcada `is_demo`) tem duas contas públicas, operador e leitor. Troca de senha, criação e edição de usuários e chaves de API respondem 403. Tarefas com mais de `DEMO_RETENTION_HOURS` horas são apagadas. As credenciais públicas só dão acesso a essa organização.

Limites: sem MFA, sem rotação automática de chaves, sem auditoria externa de segurança.

## Dependências

`npm audit` e `npm audit --omit=dev` retornam 0 vulnerabilidades. `@fastify/static` 11.x usa `glob` 14, fora da faixa afetada pelo GHSA-qxr8-q827-836c. A cobertura dos arquivos estáticos está em `apps/api/src/static.test.ts` (arquivos, fallback da SPA e cabeçalhos).
