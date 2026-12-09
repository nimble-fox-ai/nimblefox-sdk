// Tests: read only check.

using System;
using System.Collections.Generic;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    internal static class ReadOnlyCheck
    {
        /// <summary>Asserts read-only at every depth; returns how many containers it walked.</summary>
        public static int AssertDeep(object value, string where)
        {
            switch (value)
            {
                case IDictionary<string, object> map:
                {
                    Assert.True(map.IsReadOnly, where + ": IsReadOnly");
                    var keys = new List<string>(map.Keys);
                    Assert.Throws<NotSupportedException>(() => map.Add("__added", 1));
                    Assert.Throws<NotSupportedException>(() => map.Clear());
                    if (keys.Count > 0)
                    {
                        Assert.Throws<NotSupportedException>(() => map.Remove(keys[0]));
                        Assert.Throws<NotSupportedException>(() => map[keys[0]] = null);
                    }
                    Assert.Equal(keys.Count, map.Count);
                    int n = 1;
                    foreach (var key in keys) n += AssertDeep(map[key], where + "." + key);
                    return n;
                }
                case IList<object> list:
                {
                    Assert.True(list.IsReadOnly, where + ": IsReadOnly");
                    int count = list.Count;
                    Assert.Throws<NotSupportedException>(() => list.Add(1));
                    Assert.Throws<NotSupportedException>(() => list.Insert(0, 1));
                    Assert.Throws<NotSupportedException>(() => list.Clear());
                    if (count > 0)
                    {
                        Assert.Throws<NotSupportedException>(() => list.RemoveAt(0));
                        Assert.Throws<NotSupportedException>(() => list.Remove(list[0]));
                        Assert.Throws<NotSupportedException>(() => list[0] = null);
                    }
                    Assert.Equal(count, list.Count);
                    int n = 1;
                    for (int i = 0; i < count; i++) n += AssertDeep(list[i], where + "[" + i + "]");
                    return n;
                }
                default:
                    return 0;
            }
        }
    }
}
