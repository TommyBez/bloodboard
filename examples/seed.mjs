// Replay the sample through Board. Claims are real leases on the in-memory demo.
import sample from './board.json' with { type: 'json' }
import channels from './channels.json' with { type: 'json' }

export const demoChannels = [sample.channel, ...channels.map(c => c.channel)]

export async function seed(team) {
  for (const { channel, threads, post } of [sample, ...channels]) {
    const rows = threads.toReversed()
    const tasks = await team.tasks.createMany(channel, rows.map(({ message: m }) => ({
      key: m.id, text: m.text, needs: m.task.needs?.map(key => ({ key })),
      labels: Object.fromEntries((m.labels ?? []).map(l => [l.key, l.value])),
    })))
    for (const [index, { id }] of tasks.entries()) {
      const { message: { task: t }, replies = [] } = rows[index]
      if (t.state === 'blocked') await team.tasks.block(id, t.reason)
      if (t.holder) await team.as(t.holder).tasks.claim(id, { lease: 3600 })
      if (t.state === 'completed' || t.state === 'failed') {
        const claim = await team.as(t.assigned ?? 'flux').tasks.claim(id)
        if (t.state === 'completed') await claim.complete(t.result)
        else await claim.fail(t.reason)
      }
      for (const reply of replies) await team.as(reply.actor).reply(id, reply.text)
    }
    if (post) await team.as(post.actor).post(channel, post.text)
  }
  await team.as('flux').post(sample.channel, 'Staging is ready for the next build.')
}
