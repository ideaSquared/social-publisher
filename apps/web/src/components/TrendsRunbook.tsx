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
        These are made on your PC. They wait under <strong>Being made</strong>, with the shots they
        need, until you do these steps. Every other trend is made by the server, by itself, within
        30 minutes.
      </p>
      <ol>
        <li>
          On your PC, open a terminal in the <code>social-generator</code> folder.
        </li>
        <li>
          Type <code>python trend_build.py --game</code> and press Enter.
        </li>
        <li>
          It opens Muck In once for each shot, records it and closes it. Do not use the PC while it
          records.
        </li>
        <li>
          If it says <q>Nothing else to build</q>: stop. There is nothing to do.
        </li>
        <li>
          When it finishes, the trend moves from <strong>Being made</strong> to{' '}
          <strong>To post</strong>. Go to Part 2.
        </li>
      </ol>
      <p>
        The first time only, set where the game is (two commands, in a new terminal afterwards):{' '}
        <code>
          setx MUCKIN_EXE &quot;B:\GameDev\game-muck-in\Builds\capture-dev\MuckIn.exe&quot;
        </code>{' '}
        and{' '}
        <code>
          setx MUCKIN_CAPTURE_SCRIPT &quot;B:\GameDev\game-muck-in\tools\capture-shot.ps1&quot;
        </code>
        .
      </p>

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
          On your phone, press <strong>Save video to Photos</strong>, then{' '}
          <strong>Save Video</strong>. On a computer, press <strong>Download video</strong> and send
          it to your phone.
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

      <h2>TikTok accounts that post through Postiz</h2>
      <p>
        If a TikTok row has a <strong>Send to TikTok</strong> button, use it instead of downloading
        the video for that account:
      </p>
      <ol>
        <li>
          On the TikTok row, press <strong>Send to TikTok</strong>. The video and the caption go to
          the account’s TikTok inbox as a draft.
        </li>
        <li>On your phone, open TikTok. Open the draft in your Inbox.</li>
        <li>
          Tap <strong>Add sound</strong> and use the sound under <strong>Sound to use</strong>.
        </li>
        <li>Post it in TikTok within 24 hours. TikTok deletes the draft after that.</li>
        <li>
          On this page, on the TikTok row, press <strong>Mark as posted</strong>.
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
