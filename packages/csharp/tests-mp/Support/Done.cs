// Test support: done.

using System.Threading.Tasks;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    internal static class Done
    {
        public static T Value<T>(Task<T> task)
        {
            Assert.True(task.IsCompletedSuccessfully, "the Task completed successfully, without waiting");
            return task.Result;
        }

        /// <summary>A process's output read to its end (the process has exited).</summary>
        public static string Read(Task<string> read) => read.GetAwaiter().GetResult();
    }
}
