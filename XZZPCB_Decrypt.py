# Credit to @MuertoGB for cracking the main DES decryption key

from Crypto.Cipher import DES
import binascii
import struct
import sys
import os
import argparse

# Hardcoded DES key in hexadecimal format
MASTER_KEY = "DCFC12AC00000000"


def hex_to_bytes(hex_string):
    return binascii.unhexlify(hex_string)


def decrypt_with_des(encrypted_data):
    # Blocks are zero padded, not PKCS7 padded, so the output keeps its size.
    des = DES.new(hex_to_bytes(MASTER_KEY), DES.MODE_ECB)
    return des.decrypt(bytes(encrypted_data))


def read_u32(data, pos):
    return struct.unpack_from("<I", data, pos)[0]


def de_xor_data(data):
    """XOR covers everything up to the end of the net block."""
    key = data[0x10]
    header = bytes(a ^ key for a in data[:0x40])
    net_block_start = read_u32(header, 0x28) + 0x20
    net_block_size = read_u32(
        bytes(a ^ key for a in data[net_block_start : net_block_start + 4]), 0
    )
    end = net_block_start + 4 + net_block_size
    return bytearray(a ^ key for a in data[:end]) + data[end:]


def main_data_starts(data):
    """Offsets of the main data of each board in the file, current one first.

    A header whose main data does not directly follow it is followed by the
    header of an older revision of the same board.
    """
    starts = []
    header = 0x20
    while True:
        main_data_start = read_u32(data, header)
        starts.append(header + main_data_start)
        if main_data_start == 0x20:
            return starts
        header += 0x20


def find_part_blocks(data, main_data_start):
    """(offset, size) of the contents of every part block."""
    blocks = []
    pos = main_data_start + 4
    end = pos + read_u32(data, main_data_start)
    while pos < end:
        block_size = read_u32(data, pos + 1)
        if data[pos] == 0x07:
            blocks.append((pos + 5, block_size))
        pos += 5 + block_size
    return blocks


def extract_encrypted_blocks(data):
    print("Extracting encrypted blocks...")
    data = bytearray(data)

    if data[0x10] != 0x00:
        print("XORing data...")
        data = de_xor_data(data)

    blocks = find_part_blocks(data, main_data_starts(data)[0])
    return [data[pos : pos + size] for pos, size in blocks]


def decrypt_file(data):
    print("Decrypting file...")
    data = bytearray(data)

    if data[0x10] != 0x00:
        print("XORing data...")
        data = de_xor_data(data)

    for main_data_start in main_data_starts(data):
        for pos, size in find_part_blocks(data, main_data_start):
            data[pos : pos + size] = decrypt_with_des(data[pos : pos + size])

    return data


def main(input_file, mode):
    # Read the encrypted data from the input file
    with open(input_file, "rb") as f:
        encrypted_data = f.read()

    if mode == "-e":
        output_file = os.path.basename(input_file).replace(".pcb", "")
        output_directory = os.path.join(
            os.path.dirname(input_file), f"{output_file}_decrypted_blocks"
        )
        if not os.path.exists(output_directory):
            os.makedirs(output_directory)

        encrypted_blocks = extract_encrypted_blocks(encrypted_data)
        for index, block in enumerate(encrypted_blocks):
            decrypted_data = decrypt_with_des(block)

            pointer = 22
            pointer += struct.unpack("<I", decrypted_data[pointer : pointer + 4])[0]
            pointer += 4
            pointer += 31
            label_len = struct.unpack("<I", decrypted_data[pointer : pointer + 4])[0]
            pointer += 4
            label = decrypted_data[pointer : pointer + label_len]
            label = label.decode("utf-8")

            with open(
                os.path.join(
                    output_directory,
                    f"{label}_{output_file}_block_{index}.decrypted.dat",
                ),
                "wb",
            ) as f:
                f.write(decrypted_data)
    if mode == "-d":
        output_file = input_file.replace(".pcb", ".decrypted.pcb")
        decrypted_data = decrypt_file(encrypted_data)
        with open(output_file, "wb") as f:
            f.write(decrypted_data)

    print(f"Decryption successful!")


def parse_arguments():
    parser = argparse.ArgumentParser(description="Decrypt PCB files.")
    parser.add_argument(
        "-e",
        action="store_true",
        help="Extract and decrypt blocks from the input file.",
    )
    parser.add_argument(
        "-d", action="store_true", help="Decrypt the entire input file."
    )
    parser.add_argument(
        "-f", "--file", required=True, help="Path to the input PCB file."
    )
    return parser.parse_args()


if __name__ == "__main__":
    args = parse_arguments()
    if args.e or args.d:
        main(args.file, "-e" if args.e else "-d")
    else:
        print(
            "Invalid mode. Use -e to decrypt and extract blocks, or -d to decrypt and make decrypted .pcb."
        )
        print("Usage: python XZZ_PCB_Decrypt.py <-e|-d> -f <input file>")
        sys.exit(1)
