import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { PostDto, WorkspaceDto } from '@sp/contracts';
import { getPost } from '../api/client.js';
import { SelectField } from '../components/fields.js';
import { WorkspaceProvider, useWorkspace } from '../components/WorkspaceData.js';
import { ComposerForm } from '../composer/ComposerForm.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useVenture } from '../venture.js';

export { UPLOAD_NOT_REACHED_MESSAGE } from '../composer/ComposerForm.js';

/**
 * /posts/new. The post belongs to a venture: the one chosen in the top bar, the only one the
 * user can see, or one picked here first. Picking here does not change the top bar.
 */
export function NewPostRoute() {
  const { status, venture, ventures } = useVenture();
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [changing, setChanging] = useState(false);
  const manageable = ventures.filter((item) => item.canManage);

  if (status === 'ready' && ventures.length === 0) {
    return (
      <>
        <h1>New post</h1>
        <p>You do not have access to any ventures yet.</p>
      </>
    );
  }
  const onlyId = ventures.length === 1 ? ventures[0]?.id : undefined;
  const targetId = changing ? undefined : (picked ?? venture?.id ?? onlyId);
  if (targetId === undefined) {
    return (
      <VentureStep
        ventures={manageable}
        onChoose={(id) => {
          setPicked(id);
          setChanging(false);
        }}
      />
    );
  }
  return (
    <WorkspaceProvider workspaceId={targetId} heading="New post">
      <ComposerPage
        post={undefined}
        onChangeVenture={ventures.length > 1 ? () => setChanging(true) : undefined}
      />
    </WorkspaceProvider>
  );
}

/** The step before the composer when it is not clear which venture the post is for. */
function VentureStep({
  ventures,
  onChoose,
}: {
  readonly ventures: readonly WorkspaceDto[];
  readonly onChoose: (id: string) => void;
}) {
  useDocumentTitle('New post');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  if (ventures.length === 0) {
    return (
      <>
        <h1>New post</h1>
        <p>You do not have permission to change posts in any venture.</p>
        <p>
          <Link to="/posts">Back to posts</Link>
        </p>
      </>
    );
  }
  return (
    <>
      <h1>New post</h1>
      <form
        noValidate
        aria-label="Choose a venture"
        onSubmit={(event) => {
          event.preventDefault();
          if (value === '') setError('Choose a venture.');
          else onChoose(value);
        }}
      >
        <SelectField
          label="Which venture is this post for?"
          value={value}
          onChange={(next) => {
            setValue(next);
            setError(undefined);
          }}
          placeholder="Choose a venture"
          options={ventures.map((item) => ({ value: item.id, label: item.name }))}
          error={error}
        />
        <button type="submit" className="secondary">
          Continue
        </button>
      </form>
    </>
  );
}

/** /posts/:postId. The venture is the post's own, whatever the top bar shows. */
export function PostRoute() {
  const { postId } = useParams();
  // The key makes React start from a clean state when moving between posts.
  return <ExistingPost key={postId} postId={postId ?? ''} />;
}

function ExistingPost({ postId }: { readonly postId: string }) {
  const { state } = useResource(
    useCallback((signal: AbortSignal) => getPost(postId, signal), [postId]),
  );
  useDocumentTitle(
    state.status === 'error' && state.error.code === 'not_found' ? 'Post not found' : 'Edit post',
  );

  if (state.status === 'loading') {
    return (
      <>
        <h1>Edit post</h1>
        <p role="status">Loading post.</p>
      </>
    );
  }
  if (state.status === 'error') {
    return (
      <>
        <h1>{state.error.code === 'not_found' ? 'Post not found' : 'Edit post'}</h1>
        {state.error.code === 'not_found' ? (
          <p>This post does not exist, or you do not have access to it.</p>
        ) : (
          <p className="form-error" role="alert">
            <span className="error-prefix">Error: </span>
            {state.error.message}
          </p>
        )}
        <p>
          <Link to="/posts">Back to posts</Link>
        </p>
      </>
    );
  }
  return (
    <WorkspaceProvider workspaceId={state.data.workspaceId} heading="Edit post">
      <ComposerPage post={state.data} onChangeVenture={undefined} />
    </WorkspaceProvider>
  );
}

function ComposerPage({
  post,
  onChangeVenture,
}: {
  readonly post: PostDto | undefined;
  readonly onChangeVenture: (() => void) | undefined;
}) {
  const { workspace } = useWorkspace();
  const existing = post !== undefined;
  useDocumentTitle(`${existing ? 'Edit post' : 'New post'} - ${workspace.name}`);

  if (!workspace.canManage) {
    return (
      <>
        <h1>{existing ? 'Edit post' : 'New post'}</h1>
        <p>You do not have permission to change posts in this venture.</p>
        <p>
          <Link to="/posts">Back to posts</Link>
        </p>
      </>
    );
  }
  return <ComposerForm post={post} onChangeVenture={onChangeVenture} />;
}
