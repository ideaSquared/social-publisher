import { useEffect, useRef, useState } from 'react';
import type { FormEvent, RefObject } from 'react';
import { createBrandRequestSchema, updateBrandRequestSchema } from '@sp/contracts';
import type { BrandDto, SocialAccountDto } from '@sp/contracts';
import { Link } from 'react-router';
import { createBrand, deleteBrand, updateBrand } from '../api/client.js';
import { FormError, TextAreaField, TextField, useFocusFirstError } from './fields.js';
import { useFormState, validateWith } from '../forms.js';

const LABELS = { name: 'Name', description: 'Description' };
const KNOWN_FIELDS = ['name', 'description', 'slug'];

type Change = (brands: readonly BrandDto[]) => readonly BrandDto[];

interface BrandsSectionProps {
  readonly workspaceId: string;
  readonly brands: readonly BrandDto[];
  readonly accounts: readonly SocialAccountDto[];
  readonly canManage: boolean;
  readonly onChange: (change: Change) => void;
}

export function BrandsSection({
  workspaceId,
  brands,
  accounts,
  canManage,
  onChange,
}: BrandsSectionProps) {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const addRef = useRef<HTMLDivElement | null>(null);

  return (
    <section className="panel" aria-labelledby="brands-heading">
      <h2 id="brands-heading" tabIndex={-1} ref={headingRef}>
        Brands
      </h2>
      {brands.length === 0 ? (
        <>
          <p>This venture has no brands yet.</p>
          {canManage && (
            <p>
              Next step: add a brand.{' '}
              <button
                type="button"
                className="secondary"
                onClick={() => addRef.current?.querySelector('input')?.focus()}
              >
                Add a brand
              </button>
            </p>
          )}
        </>
      ) : (
        <>
          <ul className="item-list">
            {brands.map((brand) => (
              <BrandItem
                key={brand.id}
                workspaceId={workspaceId}
                brand={brand}
                accounts={accounts.filter((account) => account.brandId === brand.id)}
                canManage={canManage}
                onUpdated={(updated) =>
                  onChange((current) =>
                    current.map((item) => (item.id === updated.id ? updated : item)),
                  )
                }
                onDeleted={() => {
                  onChange((current) => current.filter((item) => item.id !== brand.id));
                  // The deleted item takes focus with it, so move focus somewhere sensible.
                  headingRef.current?.focus();
                }}
              />
            ))}
          </ul>
          <p>
            <Link to={`/accounts?venture=${encodeURIComponent(workspaceId)}`}>
              Manage this venture&apos;s accounts
            </Link>
          </p>
        </>
      )}
      {canManage && (
        <div ref={addRef}>
          <AddBrandForm
            workspaceId={workspaceId}
            onAdded={(brand) => onChange((current) => [...current, brand])}
          />
        </div>
      )}
    </section>
  );
}

function AddBrandForm({
  workspaceId,
  onAdded,
}: {
  readonly workspaceId: string;
  readonly onAdded: (brand: BrandDto) => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [added, setAdded] = useState<string | undefined>(undefined);
  const form = useFormState(KNOWN_FIELDS);
  const formRef = useFocusFirstError(form.errors);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const saved = await form.submit({
      validate: () => {
        setAdded(undefined);
        return validateWith(
          createBrandRequestSchema,
          { name, ...(description.trim() !== '' ? { description } : {}) },
          LABELS,
        );
      },
      send: async (data) => {
        const brand = await createBrand(workspaceId, data);
        onAdded(brand);
        setAdded(brand.name);
      },
      conflict: {
        field: 'name',
        message:
          'A brand with this name, or one that gives the same web address, already exists in this venture. Choose a different name.',
      },
    });
    if (saved) {
      setName('');
      setDescription('');
    }
  }

  return (
    <>
      <h3>Add brand</h3>
      {added !== undefined && <p role="status">Brand “{added}” added.</p>}
      <form
        noValidate
        ref={formRef}
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <FormError errors={form.errors} />
        <TextField
          label="New brand name"
          value={name}
          onChange={setName}
          error={form.errors['name']}
        />
        <TextAreaField
          label="New brand description (optional)"
          value={description}
          onChange={setDescription}
          error={form.errors['description']}
        />
        <button type="submit" className="secondary" disabled={form.pending}>
          Add brand
        </button>
      </form>
    </>
  );
}

type Mode = 'view' | 'edit' | 'confirm-delete';

interface BrandItemProps {
  readonly workspaceId: string;
  readonly brand: BrandDto;
  readonly accounts: readonly SocialAccountDto[];
  readonly canManage: boolean;
  readonly onUpdated: (brand: BrandDto) => void;
  readonly onDeleted: () => void;
}

function BrandItem({
  workspaceId,
  brand,
  accounts,
  canManage,
  onUpdated,
  onDeleted,
}: BrandItemProps) {
  const [mode, setMode] = useState<Mode>('view');
  const editButton = useRef<HTMLButtonElement | null>(null);
  const cancelDeleteButton = useRef<HTMLButtonElement | null>(null);
  const previousMode = useRef<Mode>('view');

  // Keep keyboard focus on something sensible when the controls swap places.
  useEffect(() => {
    if (previousMode.current !== mode) {
      if (mode === 'confirm-delete') cancelDeleteButton.current?.focus();
      if (mode === 'view') editButton.current?.focus();
      previousMode.current = mode;
    }
  }, [mode]);

  if (mode === 'edit') {
    return (
      <li>
        <EditBrandForm
          brand={brand}
          onCancel={() => setMode('view')}
          onSaved={(updated) => {
            onUpdated(updated);
            setMode('view');
          }}
        />
      </li>
    );
  }

  return (
    <li>
      <p className="item-name">{brand.name}</p>
      {brand.description !== '' && <p>{brand.description}</p>}
      {canManage && mode === 'view' && (
        <div className="actions">
          <button
            type="button"
            ref={editButton}
            aria-label={`Edit ${brand.name}`}
            onClick={() => setMode('edit')}
          >
            Edit
          </button>
          <button
            type="button"
            aria-label={`Delete ${brand.name}`}
            onClick={() => setMode('confirm-delete')}
          >
            Delete
          </button>
        </div>
      )}
      {canManage && mode === 'confirm-delete' && (
        <ConfirmDelete
          brand={brand}
          cancelRef={cancelDeleteButton}
          onCancel={() => setMode('view')}
          onDeleted={onDeleted}
        />
      )}
      <p>
        {accounts.length === 0 ? (
          <>
            No accounts yet.{' '}
            <Link to={`/accounts?venture=${encodeURIComponent(workspaceId)}&add=1`}>
              Add an account
            </Link>
          </>
        ) : (
          `${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'}`
        )}
      </p>
    </li>
  );
}

function ConfirmDelete({
  brand,
  cancelRef,
  onCancel,
  onDeleted,
}: {
  readonly brand: BrandDto;
  readonly cancelRef: RefObject<HTMLButtonElement | null>;
  readonly onCancel: () => void;
  readonly onDeleted: () => void;
}) {
  const form = useFormState([]);

  return (
    <div className="confirm" role="group" aria-label={`Confirm deleting ${brand.name}`}>
      <p>Delete the brand “{brand.name}”? This cannot be undone.</p>
      <FormError errors={form.errors} />
      <div className="actions">
        <button
          type="button"
          className="danger"
          disabled={form.pending}
          onClick={() => {
            void form
              .submit({
                validate: () => ({ data: undefined }),
                send: () => deleteBrand(brand.id),
              })
              .then((deleted) => {
                if (deleted) onDeleted();
              });
          }}
        >
          Confirm delete
        </button>
        <button type="button" ref={cancelRef} disabled={form.pending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function EditBrandForm({
  brand,
  onCancel,
  onSaved,
}: {
  readonly brand: BrandDto;
  readonly onCancel: () => void;
  readonly onSaved: (brand: BrandDto) => void;
}) {
  const [name, setName] = useState(brand.name);
  const [description, setDescription] = useState(brand.description);
  const form = useFormState(KNOWN_FIELDS);
  const formRef = useFocusFirstError(form.errors);
  const nameFieldWrapper = useRef<HTMLDivElement | null>(null);

  // Start in the name field when editing opens.
  useEffect(() => {
    nameFieldWrapper.current?.querySelector('input')?.focus();
  }, []);

  return (
    <form
      noValidate
      ref={formRef}
      aria-label={`Edit ${brand.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        void form.submit({
          validate: () => validateWith(updateBrandRequestSchema, { name, description }, LABELS),
          send: async (data) => {
            onSaved(await updateBrand(brand.id, data));
          },
          conflict: {
            field: 'name',
            message:
              'A brand with this name, or one that gives the same web address, already exists in this venture. Choose a different name.',
          },
        });
      }}
    >
      <FormError errors={form.errors} />
      <div ref={nameFieldWrapper}>
        <TextField label="Brand name" value={name} onChange={setName} error={form.errors['name']} />
      </div>
      <TextAreaField
        label="Brand description (optional)"
        value={description}
        onChange={setDescription}
        error={form.errors['description']}
      />
      <div className="actions">
        <button type="submit" className="secondary" disabled={form.pending}>
          Save brand
        </button>
        <button type="button" disabled={form.pending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
