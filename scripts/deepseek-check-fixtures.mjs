// The official testkit owns fixture registration on hosts without AgentRegistry.register.
export function registerFixtureAgent(ctx, agent, testkit) {
  if (typeof testkit?.registerTestAgent === 'function') return testkit.registerTestAgent(ctx, agent);
  return ctx.agents.register(agent);
}
