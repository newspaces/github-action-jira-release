import { context } from '@actions/github'
import * as core from '@actions/core'

import setFixVersion from './jira-issues-updater'
import jiraClient from './jira-client'
import getJiraTicketsFromCommits from './github-api-client'

async function findVersion(projectId, name) {
  const versions = await jiraClient
    .get(`rest/api/3/project/${projectId}/versions`)
    .json()
  return versions.find((version) => version.name === name)
}

async function releaseVersion(projectId, name, tickets) {
  const release = {
    released: true,
    releaseDate: new Date().toISOString().slice(0, 10),
  }
  let version = await findVersion(projectId, name)
  if (!version) {
    try {
      version = await jiraClient
        .post('rest/api/3/version', {
          json: { projectId, name, description: tickets.join(','), ...release },
        })
        .json()
      core.info(`Created released Jira version ${name} (${version.id}).`)
      return version
    } catch (error) {
      // A concurrent run can create the same version between the lookup and POST.
      if (![400, 409].includes(error.response?.statusCode)) throw error
      version = await findVersion(projectId, name)
      if (!version) throw error
    }
  }

  if (version.released) {
    core.info(`Jira version ${name} (${version.id}) is already released.`)
    return version
  }

  const updated = await jiraClient
    .put(`rest/api/3/version/${version.id}`, {
      json: release,
    })
    .json()
  core.info(`Released existing Jira version ${name} (${version.id}).`)
  return updated
}

async function run() {
  try {
    if (!context.ref.startsWith('refs/tags/'))
      throw new Error('Expected a Git tag ref.')
    const tag = context.ref.slice('refs/tags/'.length)
    const name = `${context.repo.repo}-${tag.split('/').pop().replace(/^v/, '')}`
    const tickets = await getJiraTicketsFromCommits(tag)
    const version = await releaseVersion(
      core.getInput('project_id', { required: true }),
      name,
      tickets
    )

    core.setOutput('jira_release_id', version.id)
    core.setOutput('jira_release_name', version.name)
    await setFixVersion(tickets, version)
  } catch (error) {
    core.setFailed(error.message)
  }
}

run()
