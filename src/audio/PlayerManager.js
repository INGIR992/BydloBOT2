import { GuildPlayer } from './GuildPlayer.js';

export class PlayerManager {
  constructor() {
    this.players = new Map();
  }

  get(guildId) {
    return this.players.get(guildId) || null;
  }

  getOrCreate(guildId) {
    let player = this.players.get(guildId);
    if (!player || player.isDestroyed) {
      player = new GuildPlayer(guildId, (id) => {
        if (this.players.get(id) === player) {
          this.players.delete(id);
        }
      });
      this.players.set(guildId, player);
    }
    return player;
  }

  destroy(guildId, reason = null) {
    const player = this.players.get(guildId);
    if (player) {
      player.destroy(reason);
      this.players.delete(guildId);
    }
  }

  destroyAll() {
    for (const player of this.players.values()) {
      player.destroy();
    }
    this.players.clear();
  }
}
