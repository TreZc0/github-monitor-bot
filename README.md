# github-monitor-bot

A Discord bot that announces releases and tags from GitHub, GitLab and Forgejo repositories. It also reads Atom and RSS release feeds, including feeds that combine multiple hosts.

## Setup

1. Create a `tokens.json` file in the project root.

   ```json
   {
     "DISCORD_TOKEN": "your-discord-bot-token",
     "GITHUB_TOKEN": "your-optional-github-token"
   }
   ```

   You can omit `GITHUB_TOKEN` for public GitHub repositories. The bot sends it only to the GitHub API. GitLab and Forgejo repositories must be publicly readable.

2. Run `npm ci` to install dependencies and `node index.js` to start the bot.
3. Use `/setchannel channel:#updates` in Discord. All configured channels receive notifications for all subscriptions.

## Repository commands

Use `/addrepo` with a GitHub shorthand or a full repository URL. Use the same input with `/removerepo` to unsubscribe, even if the server is offline.

```text
/addrepo repo:owner/repo
/addrepo repo:https://github.com/owner/repo
/addrepo repo:https://gitlab.com/group/subgroup/project
/addrepo repo:https://codeberg.org/owner/repo
/addrepo repo:https://git.example.org/owner/repo
/removerepo repo:https://git.example.org/owner/repo
```

The bot recognizes GitHub.com, GitLab.com and Codeberg directly. For other public hosts, it checks Forgejo's version endpoint and then tries GitLab's project endpoint if needed. Successful detections are saved in `repos.json` and reused for repositories and feeds. Failed lookups are cached for one minute. Existing subscriptions without a host continue to use GitHub.

Self-hosted instances must serve their API over HTTPS at the root of the host. A custom port is supported. The bot blocks connections to local and private network addresses, including feed redirects.

On registration, the bot checks the repository and records the current tag and release without posting them. Every 30 minutes it checks for changes. A new release takes priority over a new tag in the same poll. Commits are tracked without notifications.

## Feed commands

```text
/add-feed url:https://codeberg.org/forgejo/forgejo/releases.atom
/add-feed url:https://gitlab.com/gitlab-org/cli/-/releases.atom
/remove-feed url:https://gitlab.com/gitlab-org/cli/-/releases.atom
```

Feeds are checked every 15 minutes. The first nonempty poll records the latest timestamp. Later polls announce newer entries in chronological order. Each entry should include a timestamp and a link to the repository or release. If discovery fails, the bot retries the entry once on the next poll if it is still in the feed.

The bot skips feed entries for manually monitored repositories. It compares both the host and the full project path, so repositories with the same name on different hosts can be monitored independently.

