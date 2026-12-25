const { SlashCommandBuilder, MessageFlags } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('addrepo')
    .setDescription('Monitor a GitHub, GitLab or Forgejo repository for updates')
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

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const label = repoLabel(ref);
    const exists = () => data.repos.some(r => repoKey(r) === repoKey(ref));
    if (exists()) return interaction.editReply(`${label} is already monitored.`);

    let project;
    try {
      project = await monitor.resolve(ref, true);
      await monitor.pollRepository(project);
    } catch (error) {
      console.error(`Could not add ${label}:`, error.message);
      return interaction.editReply('Could not verify the repository. Check the URL and that its GitHub, GitLab or Forgejo API is accessible.');
    }

    // Another command may have added the same project during detection.
    if (exists()) return interaction.editReply(`${label} is already monitored.`);
    data.repos.push({ ...project, lastCommit: null });
    writeData();
    return interaction.editReply(`Now monitoring **${label}** (${project.provider}).`);
  }
};
