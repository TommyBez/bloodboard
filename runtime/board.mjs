// Only fields used by the typed Blood view cross the boundary. In particular,
// no credentials, claim tokens, raw event payloads, or attachment bytes.
function message(m) {
  const task = m.task
  return {
    id: m.id,
    text: m.deleted ? 'Deleted message' : m.text || m.attachments[0]?.name || 'Untitled',
    actor: m.by.actor,
    author: m.by.profile || m.author?.handle || m.author?.name || m.by.actor,
    at: Date.parse(m.createdAt),
    labels: Object.entries(m.labels).filter(([key]) => !key.startsWith('board.'))
      .map(([key, value]) => ({ key, value })),
    blocks: m.blocks.map(({ schema, version, data }) => ({ schema, version, json: JSON.stringify(data) })),
    task: task ? {
      state: task.state,
      holder: task.claim?.actor ?? '',
      assigned: task.for ?? '',
      reason: task.blocked?.reason ?? task.reason ?? '',
      result: task.result ?? '',
      needs: task.needs ?? [],
    } : null,
  }
}

function activity(event) {
  const m = event.message
  return {
    kind: m.re && event.type === 'message.posted' ? 'message.replied' : event.type,
    id: m.re || m.id,
    text: m.text,
    author: event.actor?.handle || event.actor?.name || m.author?.handle || m.by.actor,
    actor: event.actor?.id || m.by.actor,
    at: Date.parse(event.createdAt),
  }
}

// Ask Board for one extra reply to detect older history without a count query.
const replyLimit = 50
async function conversation(team, id, full) {
  const { message: root, replies } = await team.thread(id, full ? undefined : { limit: replyLimit + 1 })
  const older = !full && replies.length > replyLimit
  return {
    message: message(root),
    replies: (older ? replies.slice(-replyLimit) : replies).map(message),
    older,
  }
}

export async function snapshot(team, route, params, channel) {
  const before = params.get('before') || ''
  const query = params.get('q')?.trim() || ''
  const state = route.tasks ? params.get('state') || '' : ''
  const label = [...route.labels]
  if (route.tasks) label.push(state ? 'board.task=' + state : 'board.task')
  const page = route.limit ? await team.threads({
    channel, limit: route.limit, label: label.length ? label : undefined,
    before: before || undefined, text: query || undefined,
  }) : null
  // Read optional panels after the first cursor. This covers changes between
  // reads on the next poll, even if only one panel has seen them.
  const id = params.get('thread')
  const recent = route.events && team.poll({
    channel, last: route.events, label: route.labels.length ? route.labels : undefined,
  })
  if (!page && id) await recent
  const [feed, detail] = await Promise.all([
    recent, id ? conversation(team, id, params.get('full') === '1') : null,
  ])
  return {
    path: route.path, channel, query, state, before,
    compose: params.get('compose') || '',
    cursor: page?.cursor ?? feed.cursor, older: page?.older ?? '', now: Date.now(),
    threads: (page?.threads ?? []).toReversed().map(t => ({
      message: message(t.message), replies: t.replies, last: t.last ? message(t.last) : null,
    })),
    events: feed ? feed.events.toReversed()
      .filter(e => e.message && !e.message.deleted && !(e.type === 'message.posted' && e.message.task))
      .map(activity) : [],
    detail,
  }
}

// The scoped SDK handle enforces channel access and the native task lifecycle.
export async function write(team, channel, form) {
  const text = form.get('text')?.trim()
  const id = form.get('id')
  const action = form.get('action')
  if (action === 'task' && text) {
    const { task } = await team.tasks.create(channel, { text })
    return task.id
  }
  if (action === 'post' && text) return (await team.post(channel, text)).id
  if (!id) return
  if (action === 'reply' && text) await team.reply(id, text)
  else if (action === 'block' && text) await team.tasks.block(id, text)
  else if (action === 'unblock') await team.tasks.unblock(id)
  else if (action === 'reopen') await team.tasks.reopen(id)
  else if (action === 'convert') await team.tasks.create({ re: id })
  else return
  return id
}
