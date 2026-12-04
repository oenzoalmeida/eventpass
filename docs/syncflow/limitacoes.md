# Limitações conhecidas

- **Docker Compose não foi executado localmente** (não há Docker no ambiente de desenvolvimento). Os arquivos foram escritos, mas a validação funcional depende do job `compose` do GitHub Actions. Validar a sintaxe não equivale a testar.
- **GitHub Actions.** O token disponível não tem o escopo `workflow`; o arquivo do workflow foi criado pela sessão web autorizada e o workflow `CI` precisou ser reativado na aba Actions (estava marcado como desativado após a recriação do arquivo). Se o workflow rodou, o resultado está na aba Actions do PR; se não, isso consta no relatório.
- **Entrega at-least-once**, sem exactly-once. Efeitos em sistemas externos exigem idempotência própria.
- **Inanição** de prioridades baixas sob carga contínua alta (sem aging).
- **Benchmarks** em máquina de 2 vCPUs com banco local; poucas repetições. Ordem de grandeza, não capacidade de produção.
- **Sem MFA**, sem rotação automática de chaves, sem auditoria externa.
- **Hospedagem gratuita contínua** não encontrada (veja `hospedagem-gratuita.md`).
- **Acessibilidade e responsividade:** verificadas por testes de componentes e por capturas reais nos dois tamanhos, sem leitor de tela real nem auditoria WCAG completa.
- O queue `claim` é global entre organizações (um pool de workers atende todas); isolamento vale para dados e API, não para capacidade.
