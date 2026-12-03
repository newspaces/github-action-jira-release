import { context, getOctokit } from '@actions/github'
import * as core from '@actions/core'

const token = process.env.GITHUB_TOKEN
if (!token) throw new Error('GITHUB_TOKEN is not set')
const github = getOctokit(token)

async function previousTagFor(tag) {
  let found = false
  for await (const page of github.paginate.iterator(
    github.rest.repos.listTags,
    {
      ...context.repo,
      per_page: 100,
    }
  )) {
    for (const candidate of page.data) {
      if (found) return candidate.name
      found = candidate.name === tag
    }
  }
  if (!found)
    throw new Error(`GitHub did not return the triggering tag ${tag}.`)
}

export default async function getJiraTicketsFromCommits(tag) {
  const previous = await previousTagFor(tag)
  if (!previous) {
    core.info(
      `No preceding tag for ${tag}. Keeping the existing Jira ticket assignments.`
    )
    return []
  }
  const ticketPattern = new RegExp(
    `(${core.getInput('project_key')}-\\d+)`,
    'i'
  )
  const tickets = new Set()
  for await (const page of github.paginate.iterator(
    github.rest.repos.compareCommitsWithBasehead,
    {
      ...context.repo,
      basehead: `${previous}...${tag}`,
      per_page: 100,
    }
  )) {
    for (const commit of page.data.commits) {
      const match = ticketPattern.exec(commit.commit.message)
      if (match) tickets.add(match[1].toUpperCase())
    }
  }
  return [...tickets]
}
