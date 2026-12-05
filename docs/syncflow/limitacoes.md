# Limitações conhecidas

- **Docker Compose** é validado pelo job `compose` do GitHub Actions (sobe Postgres, migração, API e workers e verifica a saúde da API). Não houve execução manual em máquina local com Docker.
- **Entrega at-least-once**, sem exactly-once. Efeitos em sistemas externos exigem idempotência própria.
- **Inanição:** mitigada por envelhecimento de prioridade (migração 002, experimento E4). Limite do envelhecimento: ele só atua em tarefas em fila; a prioridade final de uma tarefa envelhecida pode alcançar 100, então com carga contínua de prioridade 100 tarefas antigas competem em igualdade (desempate por antiguidade). Não há garantia de latência máxima, só de progresso.
- **Benchmarks** em máquina de 2 vCPUs com banco local; poucas repetições. Ordem de grandeza, não capacidade de produção.
- **Sem MFA**, sem rotação automática de chaves, sem auditoria externa.
- **Demonstração pública em camada de entrada** (veja `hospedagem.md`): sem SLA, primeiro acesso lento, worker embutido sob demanda em vez de workers contínuos, e dados de demonstração apagados periodicamente. Não representa capacidade de produção.
- **Acessibilidade e responsividade:** axe-core em Chrome real (WCAG 2.2 AA + boas práticas) em 11 páginas, dois temas e 7 larguras (320 a 1920 px): 0 violações e 0 rolagem horizontal na versão final. O axe cobre cerca de metade dos critérios WCAG; **não houve leitor de tela real nem teste manual de teclado completo**.
- **Dependências:** `npm audit` com 0 vulnerabilidades após atualizar `@fastify/static` para 11.x (ver `seguranca.md`).
- **Limites de consumo** (taxa, corpo, fila por organização, chaves) são por processo de API; com várias réplicas da API o limite por IP/principal é multiplicado, pois o contador fica em memória.
- O queue `claim` é global entre organizações (um pool de workers atende todas); isolamento vale para dados e API, não para capacidade.
