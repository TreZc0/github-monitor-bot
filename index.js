const fs = require('node:fs');
const path = require('node:path');
const dns = require('node:dns');
const net = require('node:net');
const axios = require('axios');
const ipaddr = require('ipaddr.js');
const { XMLParser } = require('fast-xml-parser');
const { Client, Collection, GatewayIntentBits, MessageFlags } = require('discord.js');

function startBot() {
  const tokensPath = path.join(__dirname, 'tokens.json');
  if (!fs.existsSync(tokensPath)) throw new Error('Create tokens.json as described in the README.');
  const { DISCORD_TOKEN, GITHUB_TOKEN } = JSON.parse(fs.readFileSync(tokensPath, 'utf8'));
  if (!DISCORD_TOKEN) throw new Error('DISCORD_TOKEN must be defined in tokens.json.');

  const file = path.join(__dirname, 'repos.json');
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { repos: [], channels: [] };
  data.feeds ??= [];
  const writeData = () => fs.writeFileSync(file, JSON.stringify(data, null, 2));
  const monitor = createMonitor(data, writeData, GITHUB_TOKEN);
  if (!fs.existsSync(file)) writeData();

  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const commands = new Collection();
  for (const name of fs.readdirSync(path.join(__dirname, 'commands'))) {
    if (!name.endsWith('.js')) continue;
    const command = require('./commands/' + name);
    commands.set(command.data.name, command);
  }

  client.on('interactionCreate', async interaction => {
    if (!interaction.isChatInputCommand()) return;
    const command = commands.get(interaction.commandName);
    if (!command) return;
    try {
      await command.execute(interaction, data, writeData, monitor);
    } catch (error) {
      console.error(error);
      const content = 'There was an error executing that command.';
      if (interaction.deferred) await interaction.editReply(content);
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    }
  });

  async function poll(entries, check) {
    if (!entries.length) return;
    const channels = [];
    for (const { channelId } of data.channels) {
      const ch = await client.channels.fetch(channelId).catch(() => null);
      if (ch?.send) channels.push(ch);
    }
    if (!channels.length) return;
    for (const entry of entries) {
      try {
        const messages = await check(entry);
        for (const content of messages) {
          await Promise.all(channels.map(ch =>
            ch.send({ content, allowedMentions: { parse: [] } })
              .catch(err => console.error(`Could not notify channel ${ch.id}:`, err.message))
          ));
        }
      } catch (err) {
        console.error(`Error checking ${entry.url || repoLabel(entry)}:`, err.message);
      }
    }
    writeData();
  }

  client.once('ready', async () => {
    console.log(`Logged in as ${client.user.tag}`);
    const definitions = commands.map(cmd => cmd.data.toJSON());
    for (const guild of client.guilds.cache.values()) await guild.commands.set(definitions);

    const checkAllRepos = () => poll(data.repos, monitor.pollRepository);
    const checkAllFeeds = () => poll(data.feeds, monitor.pollFeed);
    await checkAllRepos();
    setInterval(checkAllRepos, 30 * 60 * 1000);
    await checkAllFeeds();
    setInterval(checkAllFeeds, 15 * 60 * 1000);
  });
  client.login(DISCORD_TOKEN);
}

function checkAddress(address) {
  const ip = ipaddr.parse(address);
  const globalIPv6 = ip.kind() === 'ipv6' && ip.match(ipaddr.parse('2000::'), 3);
  if (ip.range() !== 'unicast' || (ip.kind() === 'ipv6' && !globalIPv6)) {
    throw new Error('Only public network addresses are supported.');
  }
}

// Check the addresses used by the socket itself, avoiding a second DNS lookup.
function publicLookup(host, options, callback) {
  dns.lookup(host, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    try {
      if (!addresses.length) throw new Error('No addresses found.');
      for (const { address } of addresses) checkAddress(address);
    } catch (err) {
      return callback(err);
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

async function publicGet(url, { githubToken, timeout = 10000, feed = false } = {}) {
  const signal = AbortSignal.timeout(timeout);
  let target = new URL(url);
  for (let redirects = 0; ; redirects++) {
    if (target.username || target.password ||
        (target.protocol !== 'https:' && !(feed && target.protocol === 'http:'))) {
      throw new Error('Unsupported URL.');
    }
    const host = target.hostname.replace(/^\[|\]$/g, '');
    // Node bypasses lookup for IP literals.
    if (net.isIP(host)) checkAddress(host);

    const headers = { 'User-Agent': 'discord-github-bot' };
    if (githubToken && target.origin === 'https://api.github.com' && !feed) {
      headers.Authorization = `token ${githubToken}`;
    }
    const res = await axios.get(target.href, {
      headers, signal, timeout, lookup: publicLookup, proxy: false, maxRedirects: 0,
      maxContentLength: 8 * 1024 * 1024,
      responseType: feed ? 'text' : 'json',
      validateStatus: status => (status >= 200 && status < 300) ||
        (feed && redirects < 5 && [301, 302, 303, 307, 308].includes(status)),
    });
    if (res.status < 300) return res.data;
    if (!res.headers.location) throw new Error('Missing redirect destination.');
    target = new URL(res.headers.location, target);
  }
}

const knownHosts = {
  'github.com': 'github',
  'gitlab.com': 'gitlab',
  'codeberg.org': 'forgejo',
};

function parseRepo(input, fromFeed = false) {
  if (typeof input !== 'string') return null;
  let text = input.trim();
  if (!fromFeed && /^[\w.-]+\/[\w.-]+$/.test(text)) text = 'github.com/' + text;
  if (!fromFeed && !/^https?:\/\//i.test(text)) text = 'https://' + text;

  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
  const host = url.host === 'www.github.com' ? 'github.com' : url.host;
  if (!url.hostname.includes('.') && !url.hostname.startsWith('[')) return null;

  let parts = url.pathname.slice(1).replace(/\/$/, '').split('/');
  if (fromFeed) {
    const separator = parts.indexOf('-', 2);
    if (separator >= 2) parts = parts.slice(0, separator);
    else if (host === 'github.com' || ['releases', 'tags', 'src'].includes(parts[2])) {
      parts = parts.slice(0, 2);
    }
  }
  parts[parts.length - 1] = parts.at(-1).replace(/\.git$/, '');
  if (parts.length < 2 || parts.some(p => !/^[\w.-]+$/.test(p) || p === '.' || p === '..' || p === '-')) return null;
  if (['github.com', 'codeberg.org'].includes(host) && parts.length !== 2) return null;
  return { host, repo: parts.join('/') };
}

// Entries written before multi-host support contain only owner/repo.
function repoLabel({ host = 'github.com', repo }) {
  return host === 'github.com' ? repo : `${host}/${repo}`;
}

function repoKey({ host = 'github.com', repo }) {
  return `${host}/${repo}`.toLowerCase();
}

function apiBase({ provider, host, repo }) {
  if (provider === 'github') return `https://api.github.com/repos/${repo}`;
  if (provider === 'gitlab') return `https://${host}/api/v4/projects/${encodeURIComponent(repo)}`;
  return `https://${host}/api/v1/repos/${repo}`;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  isArray: name => ['entry', 'item', 'link'].includes(name),
});

function entryLinks(entry) {
  // Prefer Atom's alternate HTML link over self links and enclosures.
  const links = (entry.link || [])
    .filter(link => !link['@_rel'] || link['@_rel'] === 'alternate')
    .map(link => typeof link === 'string' ? link : link['@_href'] || link['#text']);
  return [...new Set([...links, entry.id, entry.guid?.['#text'] || entry.guid])]
    .filter(link => typeof link === 'string' && /^https?:\/\//i.test(link));
}

function createMonitor(data, writeData, githubToken, get = publicGet) {
  data.instances ??= {};
  const failures = new Map();

  async function checkProject(project) {
    const { provider, repo } = project;
    const metadata = await get(apiBase(project), {
      timeout: 5000, githubToken: provider === 'github' ? githubToken : undefined,
    });
    const path = provider === 'gitlab' ? metadata?.path_with_namespace : metadata?.full_name;
    if (typeof path !== 'string' || path.toLowerCase() !== repo.toLowerCase()) {
      throw new Error('Unexpected repository response.');
    }
  }

  async function resolve(ref, validate = false) {
    const { host, repo } = ref;
    let provider = knownHosts[host] || data.instances[host];
    let checked = false;
    if (!provider) {
      const key = repoKey(ref);
      const now = Date.now();
      for (const [k, until] of failures) if (until <= now) failures.delete(k);
      if (failures.has(key)) throw new Error('Could not identify repository.');

      if (!failures.has(host)) {
        const version = await get(`https://${host}/api/forgejo/v1/version`, { timeout: 4000 })
          .catch(() => null);
        const number = version?.version ?? version?.number;
        if (typeof number === 'string' && /^v?\d+\./.test(number)) {
          provider = 'forgejo';
        } else {
          failures.set(host, now + 60000);
        }
      }
      if (!provider) {
        try {
          await checkProject({ ...ref, provider: 'gitlab' });
        } catch (err) {
          failures.set(key, now + 60000);
          throw err;
        }
        provider = 'gitlab';
        checked = true;
      }
      data.instances[host] = provider;
      writeData();
    }
    if (provider !== 'gitlab' && repo.split('/').length !== 2) {
      throw new Error('Expected owner/repository.');
    }
    const project = { host, repo, provider };
    if (validate && !checked) await checkProject(project);
    return project;
  }

  // The same poll seeds a new subscription silently and checks existing ones.
  async function pollRepository(entry) {
    const initial = !Object.hasOwn(entry, 'lastRelease') || entry.lastRelease === '';
    const { provider = 'github', host = 'github.com', repo } = entry;
    const base = apiBase({ provider, host, repo });
    const gitlab = provider === 'gitlab';
    async function first(resource) {
      // Authenticated GitHub requests can include drafts ahead of published releases.
      const skipDrafts = provider === 'github' && resource === 'releases';
      const limit = provider === 'forgejo' ? 'limit=1' : `per_page=${skipDrafts ? 5 : 1}`;
      const path = gitlab && resource !== 'releases' ? 'repository/' + resource : resource;
      const items = await get(`${base}/${path}?${limit}`, {
        githubToken: provider === 'github' ? githubToken : undefined,
      });
      if (!Array.isArray(items)) throw new Error('Unexpected API response.');
      return skipDrafts ? items.find(item => !item.draft) : items[0];
    }

    const tag = (await first('tags'))?.name;
    const release = await first('releases').catch(err => {
      // Forgejo mirrors can have the release feature disabled while exposing tags.
      if (provider !== 'forgejo' || err.response?.status !== 404) throw err;
    });
    // Empty repositories can return an error for commits even when tags work.
    const head = !initial && await first('commits').catch(err => {
      console.error(`Could not read commits for ${repoLabel(entry)}:`, err.message);
    });
    const commit = gitlab ? head?.id : head?.sha;
    if (commit && commit !== entry.lastCommit) {
      entry.lastCommit = commit;
      entry.lastCommitDate = new Date().toISOString();
    }

    const releaseId = gitlab ? release?.tag_name : release?.id;
    const newRelease = releaseId != null && releaseId !== entry.lastRelease;
    const newTag = tag && tag !== entry.lastTag;
    if (initial || newTag) entry.lastTag = tag ?? null;
    if (initial || newRelease) entry.lastRelease = releaseId ?? null;
    if (initial) return [];

    const root = `https://${host}/${repo}`;
    const label = repoLabel(entry);
    if (newRelease) {
      const url = gitlab ? `${root}/-/releases/${encodeURIComponent(releaseId)}` : release.html_url;
      return [`New release in **${label}**: **${release.name || release.tag_name}** — <${url}>`];
    }
    if (newTag) {
      const path = { gitlab: '-/tags', forgejo: 'src/tag', github: 'releases/tag' }[provider];
      return [`New tag in **${label}**: \`${tag}\` — <${root}/${path}/${encodeURIComponent(tag)}>`];
    }
    return [];
  }

  async function pollFeed(feed) {
    const raw = await get(feed.url, { feed: true, timeout: 15000 });
    const parsed = parser.parse(raw);
    const entries = [...(parsed.feed?.entry || []), ...(parsed.rss?.channel?.item || [])];
    if (!entries.length) return [];

    if (!feed.lastTimestamp && Object.keys(feed.lastSeen || {}).length) {
      feed.lastTimestamp = new Date().toISOString();
      delete feed.lastSeen;
      return [];
    }

    const last = Date.parse(feed.lastTimestamp);
    let newest = last;
    const updates = [];
    for (const entry of entries) {
      const time = Date.parse(entry.updated || entry.pubDate || entry.published);
      if (!Number.isFinite(time)) continue;
      if (!Number.isFinite(newest) || time > newest) newest = time;
      if (time > last || (feed.retry && feed.retry.includes(entryLinks(entry)[0]))) {
        updates.push({ time, entry });
      }
    }

    const messages = [];
    const retry = [];
    for (const { entry, time } of updates.sort((a, b) => a.time - b.time)) {
      const links = entryLinks(entry);
      let failed = false;
      for (const link of links) {
        const ref = parseRepo(link, true);
        if (!ref) continue;
        if (data.repos.some(r => repoKey(r) === repoKey(ref))) {
          failed = false;
          break;
        }
        try {
          const project = await resolve(ref);
          const title = typeof entry.title === 'string' ? entry.title : entry.title?.['#text'] || '';
          messages.push(`New release in **${repoLabel(project)}**: **${title}** — <${link}>`);
          failed = false;
          break;
        } catch {
          // Another link or the entry ID may point to a recognized host.
          failed = true;
        }
      }
      // Retry a failed discovery on the next poll without replaying successful entries.
      if (failed && time > last) retry.push(links[0]);
    }
    if (retry.length) feed.retry = retry;
    else delete feed.retry;
    if (Number.isFinite(newest)) feed.lastTimestamp = new Date(newest).toISOString();
    return messages;
  }

  return { parseRepo, repoKey, repoLabel, resolve, pollRepository, pollFeed, get };
}

if (require.main === module) startBot();
module.exports = { createMonitor, publicGet };
