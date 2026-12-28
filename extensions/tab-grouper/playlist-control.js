// 第一招只在这张歌单顶层执行一次。不要切标签、改地址、改静音或重设播放位置。
(() => {
  const matches = () => window === window.top
    && (location.origin === 'https://www.bilibili.com' || location.origin === 'https://bilibili.com')
    && /^\/list\/ml1000003172\/?$/.test(location.pathname);
  if (!matches()) return;

  async function resume() {
    // 即使刚刚发生站内导航，也不能把别的视频放起来。
    if (!matches()) return 'left-playlist';
    const h = new Date().getHours();
    if (h >= 2 && h < 10) return 'quiet-hours';
    const media = document.querySelector('.bpx-player-video-wrap video')
      || document.querySelector('.bpx-player-video-wrap bwp-video')
      || document.querySelector('video, bwp-video');
    if (!media || typeof media.play !== 'function') return 'player-unavailable';
    if (media.ended) return 'finished'; // 切下一首由原来的歌单脚本负责。
    // 一个从未显示过的冷标签或刚刷新还没缓冲出数据的播放器，不能过早 play() 或谎报已播放。
    if (!media.paused) return media.readyState >= 2 ? 'already-playing' : 'unconfirmed';
    if (media.readyState < 2) return 'player-unavailable';
    let timer;
    try {
      return await Promise.race([
        Promise.resolve(media.play()).then(() => !media.paused && !media.ended ? 'playing' : 'not-playing'),
        new Promise(resolve => { timer = setTimeout(() => resolve('unconfirmed'), 1600); })
      ]);
    } catch (e) {
      return e?.name === 'NotAllowedError' ? 'autoplay-blocked' : 'play-failed';
    } finally { clearTimeout(timer); }
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id === chrome.runtime.id && !sender.tab && message?.type === 'bgOpen:ping') { reply(matches() ? 'ready' : 'left-playlist'); return; }
    if (sender.id === chrome.runtime.id && !sender.tab && message?.type === 'bgOpen:state') {
      const m = document.querySelector('.bpx-player-video-wrap video') || document.querySelector('video, bwp-video');
      reply({ playing: matches() && !!m && !m.paused && !m.ended, silent: !!m && (m.muted || m.volume === 0) });
      return;
    }
    if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== 'bgOpen:playPlaylist') return;
    resume().then(status => {
      // 旧标签超过 90 分钟后油猴脚本已收工；告诉它这次又开始放了，继续管「放完切下一首」。
      if (['playing', 'already-playing', 'finished'].includes(status)) document.dispatchEvent(new Event('focusflow-playlist-resumed'));
      reply(status);
    }, () => reply('play-failed'));
    return true;
  });
})();
