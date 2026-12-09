using System;
using System.Collections;
using System.Collections.Generic;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// A decoded schema object: a read-only <c>IDictionary</c> over the type's sorted field names and one slot per field
    /// (null = absent). Every entity of a snapshot is one of these, so it costs two small arrays instead of a hash table.
    /// Mutating it throws <see cref="NotSupportedException"/> and a null key <see cref="ArgumentNullException"/>, as
    /// <c>ReadOnlyDictionary</c> does; it is also a read-only non-generic <see cref="IDictionary"/>, which Unity code
    /// (MiniJSON and the like) tests for.
    /// </summary>
    sealed class ObjectValue : IDictionary<string, object>, IReadOnlyDictionary<string, object>, IDictionary
    {
        readonly string[] names;
        readonly object[] values;
        readonly int count;

        /// <summary>Takes ownership of <paramref name="values"/> (indexed like <paramref name="names"/>, null = absent).</summary>
        public ObjectValue(string[] names, object[] values)
        {
            this.names = names;
            this.values = values;
            foreach (var v in values) if (v != null) count++;
        }

        int Index(string key) => Array.BinarySearch(names, key ?? throw new ArgumentNullException(nameof(key)), StringComparer.Ordinal);

        public bool TryGetValue(string key, out object value)
        {
            int i = Index(key);
            value = i >= 0 ? values[i] : null;
            return value != null;
        }

        public object this[string key]
        {
            get => TryGetValue(key, out var v) ? v : throw new KeyNotFoundException(key);
            set => throw ReadOnly();
        }

        public bool ContainsKey(string key) => TryGetValue(key, out _);
        public int Count => count;
        public bool IsReadOnly => true;

        public ICollection<string> Keys
        {
            get
            {
                var keys = new List<string>(count);
                for (int i = 0; i < names.Length; i++) if (values[i] != null) keys.Add(names[i]);
                return keys.AsReadOnly();
            }
        }

        public ICollection<object> Values
        {
            get
            {
                var list = new List<object>(count);
                foreach (var v in values) if (v != null) list.Add(v);
                return list.AsReadOnly();
            }
        }

        IEnumerable<string> IReadOnlyDictionary<string, object>.Keys => Keys;
        IEnumerable<object> IReadOnlyDictionary<string, object>.Values => Values;

        public IEnumerator<KeyValuePair<string, object>> GetEnumerator()
        {
            for (int i = 0; i < names.Length; i++)
                if (values[i] != null) yield return new KeyValuePair<string, object>(names[i], values[i]);
        }

        IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();

        public bool Contains(KeyValuePair<string, object> item) => TryGetValue(item.Key, out var v) && Equals(v, item.Value);

        public void CopyTo(KeyValuePair<string, object>[] array, int arrayIndex)
        {
            if (array == null) throw new ArgumentNullException(nameof(array));
            if (arrayIndex < 0 || array.Length - arrayIndex < count) throw new ArgumentOutOfRangeException(nameof(arrayIndex));
            foreach (var kv in this) array[arrayIndex++] = kv;
        }

        static NotSupportedException ReadOnly() => new NotSupportedException("decoded payload values are read-only");

        // ---- the non-generic IDictionary, read-only (a key that isn't a string is simply absent) ------------------------

        bool IDictionary.IsFixedSize => true;
        bool ICollection.IsSynchronized => false;
        object ICollection.SyncRoot => this;
        ICollection IDictionary.Keys => (ICollection)Keys;
        ICollection IDictionary.Values => (ICollection)Values;

        object IDictionary.this[object key]
        {
            get => NonGenericKey(key) is string k && TryGetValue(k, out var v) ? v : null;
            set => throw ReadOnly();
        }

        bool IDictionary.Contains(object key) => NonGenericKey(key) is string k && ContainsKey(k);

        static object NonGenericKey(object key) => key ?? throw new ArgumentNullException(nameof(key));

        IDictionaryEnumerator IDictionary.GetEnumerator() => new ReadOnlyEnumerator(this);

        void ICollection.CopyTo(Array array, int index)
        {
            if (array == null) throw new ArgumentNullException(nameof(array));
            if (index < 0 || array.Length - index < count) throw new ArgumentOutOfRangeException(nameof(index));
            foreach (var kv in this) array.SetValue(new DictionaryEntry(kv.Key, kv.Value), index++);
        }

        void IDictionary.Add(object key, object value) => throw ReadOnly();
        void IDictionary.Remove(object key) => throw ReadOnly();

        sealed class ReadOnlyEnumerator : IDictionaryEnumerator
        {
            readonly IEnumerator<KeyValuePair<string, object>> inner;
            public ReadOnlyEnumerator(ObjectValue owner) { inner = owner.GetEnumerator(); }
            public DictionaryEntry Entry => new DictionaryEntry(inner.Current.Key, inner.Current.Value);
            public object Key => inner.Current.Key;
            public object Value => inner.Current.Value;
            public object Current => Entry;
            public bool MoveNext() => inner.MoveNext();
            public void Reset() => inner.Reset();
        }

        public void Add(string key, object value) => throw ReadOnly();
        public bool Remove(string key) => throw ReadOnly();
        public void Add(KeyValuePair<string, object> item) => throw ReadOnly();
        public void Clear() => throw ReadOnly();
        public bool Remove(KeyValuePair<string, object> item) => throw ReadOnly();
    }
}
