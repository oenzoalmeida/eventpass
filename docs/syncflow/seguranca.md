# Segurança

- **Sem execução arbitrária.** Os tipos de tarefa são uma lista fechada; o payload é validado por schema zod no enfileiramento e de novo no worker. Não há `eval`, shell nem carregamento de código enviado pelo usuário.
- **Autenticação.** Sessão por cookie `sf_session` (HttpOnly, SameSite) com expiração; senhas com hash. Chaves de API guardadas apenas como hash e revogáveis.
- **Autorização.** RBAC com quatro papéis, aplicado nas rotas. Testes: `papéis: leitor só lê; operador não gerencia usuários` e `chave de API autentica, respeita o papel e revogação derruba o acesso`.
- **Isolamento por organização.** Toda consulta filtra por `org_id`. O teste `uma organização não enxerga as tarefas da outra` cobre leitura, logs e cancelamento. Ele encontrou um defeito real (logs de tarefa alheia respondiam 200 vazio); corrigido para 404.
- **Cabeçalhos e limites.** Helmet e limite de taxa nas rotas de autenticação.
- **Segredos.** Nenhuma credencial no repositório. O `docker-compose.yml` traz senha de desenvolvimento local descartável; não use em produção.
- **Dados de demonstração** são rotulados como fictícios e ficam em organização marcada `is_demo`.

Limites: sem MFA, sem rotação automática de chaves, sem auditoria externa de segurança.
