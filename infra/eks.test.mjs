import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const { Resources, Parameters } = JSON.parse(readFileSync(new URL('./eks.json', import.meta.url)))
const props = id => Resources[id].Properties

test('every resource reference resolves and the dependency graph is acyclic', () => {
  const visited = new Set()
  function walk(id, path = []) {
    if (id.startsWith('AWS::') || Parameters[id] || visited.has(id)) return
    assert.ok(Object.hasOwn(Resources, id), 'Unknown resource ' + id)
    assert.ok(!path.includes(id), path.concat(id).join(' -> '))
    const deps = [].concat(Resources[id].DependsOn ?? [])
    JSON.stringify(props(id), (key, value) => {
      if (key === 'Ref') deps.push(value)
      if (key === 'Fn::GetAtt') deps.push(value[0])
      return value
    })
    for (const dep of deps) walk(dep, [...path, id])
    visited.add(id)
  }
  for (const id of Object.keys(Resources)) walk(id)
})

test('each worker subnet reaches the internet through a local NAT', () => {
  const subnets = props('Workers').Subnets
  assert.deepEqual(subnets, props('Cluster').ResourcesVpcConfig.SubnetIds)
  assert.deepEqual(subnets.map(s => props(s.Ref).AvailabilityZone['Fn::Select'][0]), [0, 1])
  for (const {Ref: id} of subnets) {
    assert.equal(props(id).MapPublicIpOnLaunch, false)
    const association = props(id + 'Association')
    assert.equal(association.SubnetId.Ref, id)
    const route = Object.values(Resources).find(r => r.Type === 'AWS::EC2::Route' &&
      r.Properties.RouteTableId.Ref === association.RouteTableId.Ref).Properties
    assert.equal(route.DestinationCidrBlock, '0.0.0.0/0')
    const external = props(route.NatGatewayId.Ref).SubnetId.Ref
    assert.deepEqual(props(external).AvailabilityZone, props(id).AvailabilityZone)
    assert.deepEqual(props(external + 'Association').RouteTableId, props('Internet').RouteTableId)
    assert.equal(props('Internet').GatewayId.Ref, 'Gateway')
  }
})

test('API access requires explicit administrator and single IPv4 source', () => {
  const {AccessConfig, ResourcesVpcConfig: vpc} = props('Cluster')
  assert.equal(AccessConfig.BootstrapClusterCreatorAdminPermissions, false)
  assert.equal(props('Admin').PrincipalArn.Ref, 'AdminRoleArn')
  assert.equal(vpc.EndpointPrivateAccess, true)
  assert.deepEqual(vpc.PublicAccessCidrs, [{Ref:'OperatorCidr'}])
  const valid = new RegExp('^' + Parameters.OperatorCidr.AllowedPattern + '$')
  assert.match('192.0.2.128/32', valid)
  for (const input of ['0.0.0.0/0','192.0.2.0/24','999.0.0.0/32']) assert.doesNotMatch(input, valid)
})

test('nodes use encrypted storage and limit metadata access, CNI enforces policies', () => {
  const lt = props(props('Workers').LaunchTemplate.Id.Ref).LaunchTemplateData
  assert.equal(lt.MetadataOptions.HttpTokens, 'required')
  assert.equal(lt.MetadataOptions.HttpPutResponseHopLimit, 1)
  assert.equal(lt.BlockDeviceMappings[0].Ebs.Encrypted, true)
  assert.equal(JSON.parse(props('Cni').ConfigurationValues).enableNetworkPolicy, 'true')
})
