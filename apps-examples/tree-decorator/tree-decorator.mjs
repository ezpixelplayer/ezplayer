// This code is copyrighted.  The copyright holder is determined as documented in the Github repository history.
// This code is licensed under the Affero General Public License, version 3.0 or later.  Other licenses may be available from the copyright holders.

/**
 * Tree Decorator, an EZPlayer app entry (the entry for the built-in Decorate the Tree game).
 *
 * The game itself is built into the player (visitors play at /decorate/, the owner switches it on in
 * Settings > Decorate the Tree). This process only keeps the app running so it appears on the Apps card
 * with its page, which links to the game. It does nothing else.
 */

if (!process.env.EZP_APP_INSTANCE) {
    console.error('EZP_APP_INSTANCE must be set (this program is started by the player)');
    process.exit(1);
}
console.log('Tree Decorator: the game is built into the player; open /decorate/ to play.');
setInterval(() => {}, 1 << 30);
