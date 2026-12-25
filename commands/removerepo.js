const { SlashCommandBuilder, MessageFlags } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('removerepo')
    .setDescription('Stop monitoring a GitHub, GitLab or Forgejo repository')
    .addStringOption(option =>
      option.setName('repo')
        .setDescription('GitHub owner/repo or a full repository URL')
        .setRequired(true)
    ),
  async execute(interaction, data, writeData, monitor) {
    const { parseRepo, repoKey, repoLabel } = monitor;
    const ref = parseRepo(interaction.options.getString('repo'));
    if (!ref) {
      return interaction.reply({
        content: 'Use owner/repo for GitHub or a full GitHub, GitLab or Forgejo repository URL.',
        flags: MessageFlags.Ephemeral
      });
    }

    const index = data.repos.findIndex(r => repoKey(r) === repoKey(ref));
    if (index === -1) {
      return interaction.reply({
        content: `Repository **${repoLabel(ref)}** is not being monitored.`,
        flags: MessageFlags.Ephemeral
      });
    }

    data.repos.splice(index, 1);
    writeData();
    return interaction.reply({
      content: `Stopped monitoring **${repoLabel(ref)}**.`,
      flags: MessageFlags.Ephemeral
    });
  }
};
