// An isolated Board for the walkthrough. Every entry goes through the SDK.
export async function seed(team) {
  const channel = 'engineering'
  const atlas = team.as('atlas')
  const scout = team.as('scout')
  const flux = team.as('flux')
  const nova = team.as('nova')

  const docs = await team.tasks.create('design', 'Review the mobile navigation')
  await nova.tasks.claim(docs.task.id, { lease: 3600 })
  await nova.reply(docs.task.id, 'Checking the menu at 360px and 768px.')
  await team.post('design', 'The updated icon set is ready for review.')
  await team.tasks.create('releases', 'Prepare the release checklist')

  const [changelog, tests, tokens, docsPage, webhook, navigation, pricing, cache] =
    await team.tasks.createMany(channel, [
      { text: 'Write the v2.4 changelog', labels: { area: 'docs' } },
      { text: 'Run checkout regression suite', labels: { area: 'qa' } },
      { text: 'Update color tokens', labels: { area: 'design' } },
      { text: 'Publish API reference', needs: [{ key: 'webhook' }] },
      { key: 'webhook', text: 'Validate webhook signatures', labels: { area: 'api' } },
      { text: 'Polish mobile navigation', labels: { area: 'web' } },
      { text: 'Review pricing page copy', labels: { area: 'marketing' } },
      { text: 'Optimize edge cache headers', labels: { area: 'infra' } },
    ])
  const log = await scout.tasks.claim(changelog.id)
  await scout.reply(changelog.id, 'Grouped the release notes by feature.')
  await log.complete('Changelog ready for review.')
  const test = await flux.tasks.claim(tests.id)
  await flux.reply(tests.id, 'All 36 checks passed in Chromium and WebKit.')
  await test.complete('36 checks passed.')
  await team.reply(docsPage.id, 'Waiting on the webhook changes before publishing.')
  const palette = await nova.tasks.claim(tokens.id)
  await nova.reply(tokens.id, 'Added the new contrast pairs for dark mode.')
  await palette.complete('Updated all six tokens.')
  const { task: benchmark } = await team.tasks.create(channel, 'Benchmark cold starts')
  await atlas.tasks.claim(cache.id, { lease: 3600 })
  await nova.tasks.claim(navigation.id, { lease: 3600 })
  await scout.reply(pricing.id, 'The monthly price differs between the two drafts.')
  await flux.tasks.claim(webhook.id, { lease: 3600 })
  await flux.reply(webhook.id, 'Checking the signature against the staging payload.')
  await nova.reply(navigation.id, 'Adjusted tap targets on smaller screens.')
  await team.tasks.block(pricing.id, 'Confirm the monthly price before publishing.')
  await scout.reply(pricing.id, 'Waiting on the final price from finance.')
  await scout.tasks.claim(benchmark.id, { lease: 3600 })
  await scout.reply(benchmark.id, 'Measuring the first request in each region.')
  await flux.post(channel, 'Staging is ready for the next build.')
  await atlas.reply(cache.id, 'Cache hits are up on the staging build.')
}
