// A stand-in for the UnityEngine types the platform package's services use, so they compile and run outside Unity.
// JsonUtility reads public fields and ignores unknown ones, as Unity's does.
using System.Text.Json;

namespace UnityEngine
{
    public static class JsonUtility
    {
        static readonly JsonSerializerOptions Options = new JsonSerializerOptions { IncludeFields = true };

        public static T FromJson<T>(string json) => JsonSerializer.Deserialize<T>(json, Options);
    }
}
