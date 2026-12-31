// Only synthetic data. These inputs exercise every default and the tools that must never inherit it.
const defaults = { projectId: '示例', environmentId: 'test', folderId: 'dir', hostPath: '/v1', basePath: '{{base}}' }
const tools = [
  'execute_api', 'create_execution_flow', 'update_execution_flow', 'execute_flow', 'switch_environment',
  'update_environment', 'list_environment_servers', 'create_environment_server', 'update_environment_server',
  'get_environment_variables', 'upsert_environment_variable', 'delete_environment', 'delete_environment_server',
  'delete_environment_variable', 'create_folder', 'create_api', 'upsert_api', 'sync_openapi', 'list_projects', 'other'
]
const schema = {
  type: 'object', required: ['project_id', 'name', 'environment_id'],
  properties: { project_id: { type: 'string' }, environment_id: { type: 'string', description: '运行环境' } }
}
const explicit = { project_id: '', environment_id: null, folder_id: false, parent_id: 'a', base_path: 0, host_path: '/explicit' }
module.exports = { defaults, tools, schema, explicit }
if (require.main === module) {
  for (const args of [
    ['execute_api', '😀c', {}, false],
    ['😀', '😀', { 'a.b': './x/**/*.json' }, false],
    ['a😀b😀c', '😀c', { 'a.b': '\ufeffbom', 'ünï': '' }, false],
    ['execute_api', { properties: { project_id: true } }, defaults, true],
    ...[42, ['a',null,'b'], {}].map(description => ['execute_api', { properties: { environment_id: { description } } }, defaults, true])
  ]) console.log(JSON.stringify({ fn: 'projectTool', args }))
  for (const name of tools) {
    for (const settings of [defaults, {}, { projectId: '', environmentId: 'dev' }]) {
      for (const [data, isSchema] of [[{}, false], [explicit, false], [schema, true], [{}, true]]) {
        console.log(JSON.stringify({ fn: 'projectTool', args: [name, data, settings, isSchema] }))
      }
    }
  }
}
