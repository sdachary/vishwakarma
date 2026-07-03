import { describe, it } from 'node:test'
import assert from 'node:assert'

const { initializeSwarm, getSwarmStatus, registerSwarmAgent, executeSwarmTask, executeMultiAgentWorkflow } = await import('../pages/services/swarm.js')

describe('initializeSwarm', () => {
  it('creates a swarm with default topology', () => {
    const result = initializeSwarm({})
    assert.ok(result.success)
    assert.strictEqual(result.topology, 'hierarchical')
  })

  it('creates a swarm with custom topology', () => {
    const result = initializeSwarm({}, { topology: 'mesh' })
    assert.strictEqual(result.topology, 'mesh')
  })
})

describe('SwarmCoordinator', () => {
  it('registers 6 default agents on creation', () => {
    const status = getSwarmStatus()
    assert.strictEqual(status.agentCount, 6)
  })

  it('reports agent names and roles', () => {
    const status = getSwarmStatus()
    const agentIds = status.agents.map(a => a.id)
    assert.ok(agentIds.includes('terraform'))
    assert.ok(agentIds.includes('github'))
    assert.ok(agentIds.includes('security'))
    assert.ok(agentIds.includes('cicd'))
    assert.ok(agentIds.includes('database'))
    assert.ok(agentIds.includes('monitoring'))
  })
})

describe('registerSwarmAgent', () => {
  it('registers a custom agent', () => {
    const result = registerSwarmAgent({
      id: 'custom-test',
      name: 'Test Agent',
      role: 'testing',
      capabilities: ['test']
    })
    assert.ok(result.success)
    assert.strictEqual(result.agentId, 'custom-test')
  })

  it('increases agent count after registration', () => {
    const before = getSwarmStatus().agentCount
    registerSwarmAgent({
      id: `temp-${Date.now()}`,
      name: 'Temp Agent',
      role: 'temp',
      capabilities: ['temp']
    })
    const after = getSwarmStatus().agentCount
    assert.strictEqual(after, before + 1)
  })
})

describe('executeSwarmTask', () => {
  it('selects correct agents by task type', async () => {
    const result = await executeSwarmTask({}, {
      type: 'infrastructure',
      action: 'apply',
      workspace: 'prod'
    })
    assert.ok(result.swarmId)
    assert.ok(Array.isArray(result.agents))
    assert.strictEqual(result.topology, 'sequential')
  })

  it('executes sequentially by default', async () => {
    const result = await executeSwarmTask({}, {
      type: 'infrastructure',
      action: 'plan',
      workspace: 'dev'
    })
    assert.strictEqual(result.topology, 'sequential')
    assert.ok(result.results.length > 0)
  })

  it('executes in parallel when requested', async () => {
    const result = await executeSwarmTask({}, {
      type: 'infrastructure',
      action: 'plan',
      workspace: 'dev'
    }, { parallel: true })
    assert.strictEqual(result.topology, 'parallel')
  })

  it('uses preferred agents when specified', async () => {
    const result = await executeSwarmTask({}, {
      type: 'general',
      action: 'test'
    }, { agents: ['terraform'] })
    assert.deepStrictEqual(result.agents, ['terraform'])
  })

  it('reports completed status for successful tasks', async () => {
    const result = await executeSwarmTask({}, {
      type: 'data',
      operation: 'backup',
      dbType: 'postgres'
    })
    assert.strictEqual(result.status, 'completed')
  })
})

describe('executeMultiAgentWorkflow', () => {
  it('executes multi-step workflow', async () => {
    const result = await executeMultiAgentWorkflow({}, {
      steps: [
        { name: 'provision', task: { type: 'infrastructure', action: 'apply', workspace: 'prod' }, agents: ['terraform'] },
        { name: 'monitor', task: { type: 'observability', metric: 'cpu', threshold: 80 }, agents: ['monitoring'] }
      ]
    })
    assert.ok(result.workflowId)
    assert.strictEqual(result.steps.length, 2)
    assert.strictEqual(result.status, 'completed')
  })
})
