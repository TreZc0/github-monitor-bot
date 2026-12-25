const { SlashCommandBuilder, MessageFlags } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('add-feed')
    .setDescription('Monitor an Atom/XML feed for repository updates')
    .addStringOption(option =>
      option.setName('url')
        .setDescription('URL to an Atom/XML feed (e.g. a recent.atom file)')
        .setRequired(true)
    ),
  async execute(interaction, data, writeData, monitor) {
    const url = interaction.options.getString('url').trim();

    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      return interaction.reply({
        content: 'Please provide a valid HTTP/HTTPS URL.',
        flags: MessageFlags.Ephemeral
      });
    }

    if (!data.feeds) data.feeds = [];

    if (data.feeds.some(f => f.url === url)) {
      return interaction.reply({ content: 'That feed is already being monitored.', flags: MessageFlags.Ephemeral });
    }

    // Validate the URL is reachable and looks like XML/Atom
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const raw = await monitor.get(url, { feed: true });
      if (!raw.includes('<feed') && !raw.includes('<rss') && !raw.includes('<channel')) {
        return interaction.editReply('The URL does not appear to be an Atom/RSS feed.');
      }
    } catch (err) {
      return interaction.editReply(`Failed to fetch the feed: ${err.message}`);
    }

    data.feeds.push({ url, lastSeen: {} });
    writeData();
    return interaction.editReply(`Now monitoring feed: <${url}>`);
  }
};
