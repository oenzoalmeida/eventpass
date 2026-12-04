# Limitações conhecidas

- **Docker Compose não foi executado localmente** (não há Docker no ambiente de desenvolvimento). Os arquivos foram escritos, mas a validação funcional depende do job `compose` do GitHub Actions. Validar a sintaxe não equivale a testar.
- **GitHub Actions.** O token disponível não tem o escopo `workflow`; o arquivo do workflow foi criado pela sessão web autorizada e o workflow `CI` precisou ser reativado na aba Actions (estava marcado como desativado após a recriação do arquivo). Se o workflow rodou, o resultado está na aba Actions do PR; se não, isso consta no relatório.
- **Entrega at-least-once**, sem exactly-once. Efeitos em sistemas externos exigem idempotência própria.
- **Inanição:** mitigada por envelhecimento de prioridade (migração 002, experimento E4). Limite do envelhecimento: ele só atua em tarefas em fila; a prioridade final de uma tarefa envelhecida pode alcançar 100, então com carga contínua de prioridade 100 tarefas antigas competem em igualdade (desempate por antiguidade). Não há garantia de latência máxima, só de progresso.
- **Benchmarks** em máquina de 2 vCPUs com banco local; poucas repetições. Ordem de grandeza, não capacidade de produção.
- **Sem MFA**, sem rotação automática de chaves, sem auditoria externa.
- **Hospedagem gratuita contínua** não encontrada (veja `hospedagem-gratuita.md`).
- **Acessibilidade e responsividade:** axe-core em Chrome real (WCAG 2.2 AA + boas práticas) em 11 páginas, dois temas e 7 larguras (320 a 1920 px): 0 violações e 0 rolagem horizontal na versão final. O axe cobre cerca de metade dos critérios WCAG; **não houve leitor de tela real nem teste manual de teclado completo**.
- **Dependências:** 1 vulnerabilidade moderada residual em `glob` via `@fastify/static`, não alcançável por entrada de usuário; justificativa e caminho de correção em `seguranca.md`.
- **Limites de consumo** (taxa, corpo, fila por organização, chaves) são por processo de API; com várias réplicas da API o limite por IP/principal é multiplicado, pois o contador fica em memória.
- O queue `claim` é global entre organizações (um pool de workers atende todas); isolamento vale para dados e API, não para capacidade.
