import jiraClient from './jira-client'

export default async function setFixVersion(tickets, jiraVersion) {
  const results = await Promise.allSettled(
    tickets.map(async (ticket) => {
      const path = `rest/api/3/issue/${ticket}`
      const issue = await jiraClient
        .get(path, { searchParams: { fields: 'fixVersions' } })
        .json()
      if (
        issue.fields.fixVersions.some(
          (version) => version.id === jiraVersion.id
        )
      )
        return
      await jiraClient.put(path, {
        json: { update: { fixVersions: [{ add: { id: jiraVersion.id } }] } },
      })
    })
  )
  const failed = tickets.filter(
    (_, index) => results[index].status === 'rejected'
  )
  if (failed.length) {
    throw new Error(
      `Could not add Jira version ${jiraVersion.name} to ${failed.join(', ')}. Rerun the tag workflow to retry.`
    )
  }
}
