/**
 * The step-by-step runbook for trends, closed until asked for. Two parts: making the game-footage
 * videos on the owner's PC (Wellyboot Games), and posting any trend by hand.
 */
export function TrendsRunbook() {
  return (
    <details className="trends-runbook">
      <summary>Step by step: how to post a trend</summary>

      <h2>Part 1. Game-footage trends (Wellyboot Games only)</h2>
      <p>
        These are made on your PC. They appear on this page only after you do these steps. Every
        other trend is made by the server, by itself, within 30 minutes.
      </p>
      <ol>
        <li>
          On your PC, open a terminal in the <code>social-generator</code> folder.
        </li>
        <li>
          Type <code>python trend_build.py</code> and press Enter.
        </li>
        <li>
          If it says <q>Nothing else to build</q> and nothing is waiting: stop. There is nothing to
          do.
        </li>
        <li>
          If it says <q>waiting for footage</q>: it lists the clips it needs. Each line has a file
          name, a length and what to film.
        </li>
        <li>Open Muck In.</li>
        <li>
          For each clip: press <kbd>Win</kbd> + <kbd>Alt</kbd> + <kbd>R</kbd> to start recording.
          Film what the line says. Record a little longer than the length shown. Press{' '}
          <kbd>Win</kbd> + <kbd>Alt</kbd> + <kbd>R</kbd> again to stop.
        </li>
        <li>
          Save each clip as <code>.mp4</code> with the exact file name and folder from the list, for
          example <code>footage\WBG-V53\shot-01.mp4</code>.
        </li>
        <li>
          Type <code>python trend_build.py</code> again and press Enter.
        </li>
        <li>Wait for it to finish. The trend now appears on this page. Go to Part 2.</li>
      </ol>

      <h2>Part 2. Post a trend (every trend)</h2>
      <ol>
        <li>
          Under <strong>To post</strong>, pick a trend. Post it before its <strong>Use by</strong>{' '}
          date.
        </li>
        <li>
          Read <strong>Check before posting</strong>, if the trend has it.
        </li>
        <li>
          Press <strong>Download video</strong>. Send the video to your phone.
        </li>
        <li>On your phone, open TikTok. Start a new post and choose the video.</li>
        <li>
          Tap <strong>Add sound</strong>. Search for the name under <strong>Sound to use</strong> on
          this page. Choose it. (If the sound is a link, open the link on your phone instead.)
        </li>
        <li>
          On this page, on the TikTok row, press <strong>Copy caption</strong>. Paste it into
          TikTok.
        </li>
        <li>Post it in TikTok.</li>
        <li>
          On this page, on the TikTok row, press <strong>Mark as posted</strong>. (You can paste the
          post’s address first. It is optional.)
        </li>
        <li>
          Do steps 4 to 8 again for each other account on the trend: Instagram (post it as a Reel)
          and Facebook. Use that account’s own row and caption.
        </li>
        <li>
          When every account is marked as posted, the trend moves to <strong>Done</strong>.
          Finished.
        </li>
      </ol>

      <h2>If something is wrong</h2>
      <ul>
        <li>
          <strong>A trend is not here after 1 hour:</strong> look on the Drafts page. If it says
          failed, read its message there.
        </li>
        <li>
          <strong>The sound cannot be found:</strong> search for the trend’s name instead, or pick
          the sound from a video that uses it. If it is still missing, skip that account.
        </li>
        <li>
          <strong>The sound is not allowed on a business account:</strong> skip that account.
        </li>
        <li>
          <strong>Past its use-by date:</strong> the trend is probably over. You can skip it.
        </li>
      </ul>
    </details>
  );
}
